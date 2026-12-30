// The crypto core in WebAssembly, for Workers and Node. Every keyed operation and all Sylo protocol crypto runs inside the instance; this
// module moves arguments in and results out, and holds keys only as handles.
//
// One instance, one memory: a holder of one person's keys (that person's Durable Object) makes an instance of its own and keeps it in an
// instance field, never in module scope, so no other person's object can reach that memory. The compiled module holds no data and may be
// shared. Keyless work (the backend's checks, the edge's service signature) may share one instance. An instance serves one environment, fixed
// when it is made: every chain it opens is checked as that environment's verifier checks one.
//
// The phones run the same core natively, through a binding that takes the same calls (crypto/mobile): `SyloCrypto.fromNative` gives them
// this same surface over it.
//
// Every argument map below is built member by member: a caller's object never reaches the tape whole, so no member of it can name a handle.
// A member a caller may leave out is read only as the caller's own (`Object.hasOwn`), and one only a prototype or a class's getter holds
// throws: nothing the caller didn't give stands in for a member, and none it did give goes missing without a word.

import { type CompiledModule, type Memory, wasm } from "./runtime.ts";
import { readTape, type TapeMap, TapeTooLong, type TapeValue, withTape } from "./tape.ts";

export type { CompiledModule } from "./runtime.ts";
export type { TapeMap, TapeValue } from "./tape.ts";

/** A spec's refusal, with its code; or a success with its results. */
export type Result<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** A Hub head that passed the hub spec's rule 6: the generation of the key that signed it, its `seq`, the hash of the index it names, and its
 * times. */
export interface HubHead {
  readonly generation: number;
  readonly seq: number;
  readonly index: Uint8Array;
  readonly issued: number;
  readonly expires: number;
}

/** A recording part made of some of another's segments (crypto objects spec, rule 173). */
export interface CutPart {
  /** The new part's id. */
  readonly part: Uint8Array;
  /** The new part's bytes. */
  readonly bytes: Uint8Array;
  /** How many bytes of audio it holds. */
  readonly audio: number;
  /** How many segments it holds. */
  readonly segments: number;
  /** How many bytes of the longer part's data it took. */
  readonly used: number;
}

/** A result with nothing to say but that it succeeded. */
export type Empty = Readonly<Record<never, never>>;

/** A broken contract: an argument of the wrong shape, a dropped handle, another instance's handle, or an instance that trapped. */
export class SyloCryptoError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SyloCryptoError";
  }
}

/** A call refused before any of it reached the instance, its arguments past what one call takes: the same work in smaller calls goes in. */
export class CallTooLong extends SyloCryptoError {}

const ABI = 2;
const DONE = 0;
const REFUSED = 1;
const MISUSE = 2;
// crypto.getRandomValues fills at most 65536 bytes a call.
const RANDOM_CHUNK = 65_536;
// A call's arguments take at most this many bytes by default: the largest head a chain holds (2 MiB, crypto objects spec, rule 49) with room
// for the rest, and a record's largest envelope (1 MiB) twice over. A call at the cap grows an instance to about four times it, 8.5 MiB; calls
// of mixed sizes under it, to 15 to 17 MiB (rising sizes take it furthest), which the instance keeps until it is renewed.
const DEFAULT_MAX_CALL_BYTES = 2_162_688;
// A tape's lengths are 32-bit, and an instance's memory is at most 4 GiB.
const MAX_CALL_BYTES = 0xffff_ffff;
// Opening an envelope takes more than sealing its plaintext did: the envelope's header, which holds the context (at most 1,536 bytes encoded,
// crypto objects spec, rule 35) and under 200 bytes more, with room for what an open call's other arguments add (a handle, the log's
// context, the entry's own members); and a 16-byte tag per 64 KiB chunk (rule 38).
const ENVELOPE_HEADER_ROOM = 2048;
/** What a call that checks a Hub index may take whatever the instance's `maxCallBytes`: the index's 4 MiB (hub spec, rule 9) and the call's own
 * framing. */
const HUB_INDEX_CALL_BYTES = 4_194_304 + 65_536;
const CHUNK_TAG = 16;
const CHUNK = 65_536;
// The smallest cap: twice the room an open takes beyond its seal, so a seal at the smallest cap still takes 2,032 bytes of its own. Below it a
// seal would have little or no room at all, and nothing an instance is for fits in a call that small anyway.
const MIN_CALL_BYTES = 2 * ENVELOPE_HEADER_ROOM;

interface Exports {
  readonly memory: Memory;
  input(length: number): number;
  call(): number;
  output(): number;
  outputLength(): number;
  clear(): void;
  dropAll(): void;
  stackLow(): number;
  stackHigh(): number;
}

function exportsOf(instance: { readonly exports: object }): Exports {
  const exports = instance.exports as Partial<Exports>;
  const names = ["input", "call", "output", "outputLength", "clear", "dropAll", "stackLow", "stackHigh"] as const;
  if (!(exports.memory instanceof wasm.Memory) || names.some((name) => typeof exports[name] !== "function")) {
    throw new SyloCryptoError("not the crypto core's module");
  }
  return exports as Exports;
}

/** One call's status and a copy of its output, which the caller wipes once read. */
interface Ran {
  readonly status: number;
  readonly output: Uint8Array;
}

/** What runs an instance's calls: a WebAssembly instance of the module, or a native binding's instance. */
interface Engine {
  /** Runs one call's tape. Anything it throws ends the instance. */
  run(tape: Uint8Array): Ran;
  /** Runs one `device.card_pay` tape off the JavaScript thread, where the engine sends cards: a phone's native instance alone. */
  readonly pay?: (tape: Uint8Array) => Promise<Ran>;
  /** Runs one `device.import_logins` tape on the export file at `path`, which the engine reads itself: a phone's native instance alone. */
  readonly importFile?: (path: string, tape: Uint8Array) => Ran;
  /** Zeroes or drops everything the engine holds, every key and every plaintext; no call runs on it after. */
  end(): void;
  /** The bytes it holds and never gives back, for deciding when to renew: a WebAssembly instance's linear memory; 0 for a native one. */
  memoryBytes(): number;
}

/** A native instance of the core, as a platform's binding gives one (`crypto/mobile`, for iOS and Android): the WebAssembly module's calls,
 * the same tapes through the same dispatcher, with its own objects behind its handles. */
export interface NativeInstance {
  /** Runs one call: the tape of an array of the operation's name and a map of its arguments. Gives the status (0 done, 1 refused, 2 misuse)
   * and the output's tape, a copy this package wipes once read. */
  call(request: Uint8Array): Ran;
  /** Runs one `device.card_pay` call as `call` would, but off the JavaScript thread (crypto objects spec, rule 161): the binding takes the
   * purchase and the code out of the instance at once, so its other calls go on while the card is sent, and the promise gives the outcome.
   * A phone's binding has it; `call` sends no card there. */
  cardPay?(request: Uint8Array): Promise<Ran>;
  /** Runs one `device.import_logins` call as `call` would, on the export file at `path`, which the binding reads itself (crypto objects
   * spec, rule 194), so no password or key in it passes through JavaScript. A phone's binding has it. */
  importLogins?(path: string, request: Uint8Array): Ran;
  /** Drops every object, wiping every key, and refuses every later call. */
  end(): void;
}

/** A new WebAssembly instance of `module`, drawing randomness from the `crypto.getRandomValues` there is now. */
function wasmEngine(module: CompiledModule): Engine {
  const source = (globalThis as { readonly crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array } }).crypto;
  if (typeof source?.getRandomValues !== "function") {
    throw new SyloCryptoError("no crypto.getRandomValues to draw randomness from");
  }
  // Bound once: whatever later replaces the global's method, this instance keeps drawing from the one it was made with.
  const fill = source.getRandomValues.bind(source);
  let memory: Memory | undefined;
  const random = (pointer: number, length: number): void => {
    if (memory === undefined) {
      throw new SyloCryptoError("randomness asked for before the instance exists");
    }
    const [at, count] = [pointer >>> 0, length >>> 0];
    for (let offset = 0; offset < count; offset += RANDOM_CHUNK) {
      fill(new Uint8Array(memory.buffer, at + offset, Math.min(RANDOM_CHUNK, count - offset)));
    }
  };
  const exports = exportsOf(new wasm.Instance(module, { sylo: { random } }));
  const linear = exports.memory;
  memory = linear;
  const [low, high] = [exports.stackLow() >>> 0, exports.stackHigh() >>> 0];
  if (!(low < high && high <= linear.buffer.byteLength)) {
    throw new SyloCryptoError("the module gave no stack this package can wipe");
  }
  return {
    run(tape) {
      const pointer = exports.input(tape.length) >>> 0;
      new Uint8Array(linear.buffer, pointer, tape.length).set(tape);
      const status = exports.call() >>> 0;
      const output = new Uint8Array(linear.buffer, exports.output() >>> 0, exports.outputLength() >>> 0).slice();
      exports.clear();
      // No frame is live on the stack between calls, so all of it can go: whatever a call left there (keys the libraries copied, plaintext)
      // is wiped before control leaves this package. The allocator wipes the heap's freed blocks the same way.
      new Uint8Array(linear.buffer, low, high - low).fill(0);
      return { status, output };
    },
    end() {
      new Uint8Array(linear.buffer).fill(0);
    },
    memoryBytes: () => linear.buffer.byteLength,
  };
}

/** A native binding's instance, its answers checked for shape: a broken binding ends the instance, as a trap ends a WebAssembly one. */
function nativeEngine(native: NativeInstance): Engine {
  const checked = (ran: Ran): Ran => {
    const [status, output] = [ran.status, ran.output];
    if (!(Number.isInteger(status) && output instanceof Uint8Array)) {
      throw new SyloCryptoError("the native binding answered with something other than a status and a tape");
    }
    return { status, output };
  };
  const cardPay = native.cardPay?.bind(native);
  const importLogins = native.importLogins?.bind(native);
  return {
    run: (tape) => checked(native.call(tape)),
    ...(importLogins === undefined ? {} : { importFile: (path: string, tape: Uint8Array) => checked(importLogins(path, tape)) }),
    // The binding reads the tape before its promise is made, so the caller may wipe it once this returns.
    ...(cardPay === undefined ? {} : { pay: (tape: Uint8Array) => cardPay(tape).then(checked) }),
    end() {
      native.end();
    },
    memoryBytes: () => 0,
  };
}

type Outcome = { readonly ok: true; readonly value: TapeValue } | { readonly ok: false; readonly code: string; readonly report?: TapeMap };
type Caller = (operation: string, args: TapeMap) => Outcome;

function map(value: TapeValue | undefined): TapeMap {
  if (value === null || value === undefined || typeof value !== "object" || value instanceof Uint8Array || Array.isArray(value)) {
    throw new SyloCryptoError("the core answered with something other than a map");
  }
  return value as TapeMap;
}

function bytes(value: TapeValue | undefined): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new SyloCryptoError("the core answered without the bytes it owes");
  }
  return value;
}

function number(value: TapeValue | undefined): number {
  if (typeof value !== "number") {
    throw new SyloCryptoError("the core answered without the number it owes");
  }
  return value;
}

function passkeySignature(value: TapeValue | undefined): PasskeySignature {
  const members = map(value);
  return { sig: bytes(members.sig), ad: bytes(members.ad), cd: bytes(members.cd) };
}

function text(value: TapeValue | undefined): string {
  if (typeof value !== "string") {
    throw new SyloCryptoError("the core answered without the text it owes");
  }
  return value;
}

function list(value: TapeValue | undefined): readonly TapeValue[] {
  if (!Array.isArray(value)) {
    throw new SyloCryptoError("the core answered without the list it owes");
  }
  return value as readonly TapeValue[];
}

function orNull<T>(value: TapeValue | undefined, read: (value: TapeValue | undefined) => T): T | null {
  return value === null ? null : read(value);
}

/** A member of a caller's object, if the object holds it as its own. One only a prototype or a class's getter holds throws: read as absent it
 * would drop a narrowing member (a cancel record, a pin's head, a nonce seen) without a word, and read through `in` a polluted prototype
 * would add one the caller never gave. */
function own<T extends object, K extends keyof T>(object: T, name: K): T[K] | undefined {
  if (Object.hasOwn(object, name)) {
    return object[name];
  }
  if (name in Object(object)) {
    throw new SyloCryptoError(`${String(name)} comes from a prototype or a class's getter, not the object itself: give it as the object's own member`);
  }
  return undefined;
}

/** `own` for a member a union's other side doesn't name: a request's `body` or `bodyDigest`, a log item's `blob`. */
function ownMember(object: object, name: string): TapeValue | undefined {
  return own(object as Readonly<Record<string, TapeValue | undefined>>, name);
}

/** A member every caller gives as its own, whatever it holds: `pinned`, `cancelled`, `seen`, `since`. */
function required<T extends object, K extends keyof T>(object: T, name: K, why: string): Exclude<T[K], undefined> {
  const value = own(object, name);
  if (value === undefined) {
    throw new SyloCryptoError(why);
  }
  return value as Exclude<T[K], undefined>;
}

/** Refuses a member the surface no longer has, which a caller written for an older one may still pass, believing it counts. */
function stale(object: object, name: string, why: string): void {
  if (name in object) {
    throw new SyloCryptoError(why);
  }
}

/** A request's body as the caller gave it: its bytes or their SHA-256 (`bodyDigest`), exactly one, each as its own member. */
function bodyArguments(request: object): TapeMap {
  const [body, bodyDigest] = [ownMember(request, "body"), ownMember(request, "bodyDigest")];
  if ((body === undefined) === (bodyDigest === undefined)) {
    throw new SyloCryptoError("a request carries its body or the body's SHA-256 (bodyDigest), exactly one");
  }
  return body === undefined ? { bodyDigest } : { body };
}

/** Refuses a caller's object naming an environment other than the instance's: an instance signs and checks only as its own environment. */
function sameEnvironment(object: object, environment: Environment): void {
  for (const name of ["env", "environment"]) {
    const named = ownMember(object, name);
    if (named !== undefined && named !== environment) {
      throw new SyloCryptoError(`this instance serves ${environment} and signs and checks only as it: the call names another environment`);
    }
  }
}

/** A result's members, read by `shape`, or the refusal. */
function result<T>(outcome: Outcome, shape: (results: TapeMap) => T): Result<T> {
  return outcome.ok ? { ok: true, ...shape(map(outcome.value)) } : outcome;
}

/** A call's status and output as its outcome; the output is wiped once read. A misuse, or a status no version has, throws. */
function outcomeOf(status: number, output: Uint8Array): Outcome {
  let value: TapeValue;
  try {
    value = readTape(output);
  } finally {
    output.fill(0);
  }
  if (status === DONE) {
    return { ok: true, value };
  }
  if (status === REFUSED) {
    if (typeof value === "string") {
      return { ok: false, code: value };
    }
    // A refusal whose rule lets it report more (a server proof's, crypto objects spec rule 364) is a map of `code` and that member.
    const report = map(value);
    return { ok: false, code: text(report.code), report };
  }
  throw new SyloCryptoError(status === MISUSE ? text(value) : `an unknown status ${status}`);
}

/** The value of an operation that has no refusal of its own: a refusal here is a broken contract. */
function must(operation: string, outcome: Outcome): TapeMap {
  if (!outcome.ok) {
    throw new SyloCryptoError(`${operation} refused with ${outcome.code}`);
  }
  return map(outcome.value);
}

/** The pin of a verifier that keeps state (crypto objects spec, rule 66): the account, and once it has verified a head, that head's `seq` and
 * id, both or neither. A pin holding one without the other is a broken contract, never an account-only pin: rule 66's rollback and fork
 * checks need both. */
export type Pin =
  | { readonly account: Uint8Array; readonly seq?: never; readonly head?: never }
  | { readonly account: Uint8Array; readonly seq: number; readonly head: Uint8Array };

/** A chain's account, last `seq` and last head's id. */
export interface ChainSummary {
  readonly account: Uint8Array;
  readonly seq: number;
  readonly head: Uint8Array;
}

/** What a verifier keeps with its pin (crypto objects spec, rules 331, 338, 339 and 342), derived by replaying the chain. */
export interface ChainState {
  /** The chain's current identity: the genesis's, or the newest rotation head's (rule 338). */
  readonly identity: Uint8Array;
  /** The committed recovery key (rule 330), or null when no head commits one. */
  readonly recovery: Uint8Array | null;
  /** The key ids of the trusted `biometric` keys, in the order they joined: 16 at most (rule 331). */
  readonly trusted: readonly Uint8Array[];
  /** How many rotation heads the chain holds: what an object's rotation record counts (rule 342). */
  readonly rotations: number;
  /** Each scope's rotation epoch: an older epoch of that scope is never current, and its released secret is refused (rule 339). */
  readonly floors: readonly ScopeEpoch[];
  /** What each head is, from the genesis on: only a `trusted` head or a `rotation` head carries an authority (rule 333). */
  readonly kinds: readonly ("plain" | "trusted" | "rotation")[];
}

/** What a chain says for its line after its last head (crypto objects spec, rules 356 and 358): what the account's next line statement
 * states. `seq` is the head that last moved it: the genesis, or the newest head that changed the trusted set or rotated, so a head needs
 * a line statement exactly when `seq` is its own (rule 357). */
export interface LineState {
  readonly seq: number;
  /** Whether that head is a rotation head, whose statement is a handoff. */
  readonly rotation: boolean;
  readonly rotations: number;
  /** The tagged hash of the newest rotation head's id, or of the account id with none: never a head's id. */
  readonly head: Uint8Array;
  readonly identity: Uint8Array;
  /** The rotation epoch of the scope `peers`, or 0. */
  readonly floor: number;
  /** The trusted set's key ids, in increasing order of their bytes. */
  readonly set: readonly Uint8Array[];
}

/** What a contact pin holds of a contact's line and card (crypto objects spec, rule 349): the id of statement 0, the number and id of the
 * statement walked to, that statement's `rotations`, `identity` and `floor`, and the epoch of the newest card verified. */
export interface Pinned {
  readonly first: Uint8Array;
  readonly n: number;
  readonly line: Uint8Array;
  readonly rotations: number;
  readonly identity: Uint8Array;
  readonly floor: number;
  readonly epoch: number;
}

/** A contact's card that passed its check (rule 350): its epoch, the peer recipient's key id and the peer signing public key. */
export interface PersonCard {
  readonly epoch: number;
  readonly kid: Uint8Array;
  readonly spk: Uint8Array;
}

/** One number of an account's talk keys, their public halves alone (crypto objects spec, rule 372): `pk`, what a chat's secret is sealed to,
 * `spk`, what the person's chat objects are signed with, and `apk`, what an alert is sealed to. A number is newer than another when its
 * `rotations` is higher, or the same with a higher `n`. */
export interface TalkKeys {
  readonly rotations: number;
  readonly n: number;
  readonly pk: Uint8Array;
  readonly spk: Uint8Array;
  readonly apk: Uint8Array;
}

/** A web device's talk keys (crypto objects spec, change `web-talk`, rule 390): the number of a talk record whose talk secret a talk wrap gave, and
 * the two public keys that secret alone gives, by which the key page finds the card it fits. No `apk`: a web device never holds the alert secret. */
export interface WebTalkKeys {
  readonly rotations: number;
  readonly n: number;
  readonly pk: Uint8Array;
  readonly spk: Uint8Array;
}

/** A talk card that passed its check (crypto objects spec, rules 375 and 376): whose it is, and the keys it vouches for. `head` is the `seq` of the
 * newest head its maker had verified (change `web-talk`, rule 391), 0 for a card without one: no check refuses a card for it. It is null from a
 * phone's native core before version 7, which doesn't read it, as an app's script can be newer than the core it runs on. */
export interface TalkCard extends TalkKeys {
  readonly account: Uint8Array;
  readonly head: number | null;
}

/** Talk keys a device made (crypto objects spec, rules 373 to 375): the vault record that keeps them, `id` at version 1 under the kind `talk`,
 * stored before their `card` is sent; their public halves; and the handle that holds them. */
export interface TalkMade {
  readonly id: string;
  readonly envelope: Uint8Array;
  readonly card: Uint8Array;
  readonly keys: TalkKeys;
  readonly talk: Talk;
}

/** What names one talk card (crypto objects spec, rule 372): its account and its number. */
export interface TalkCardName {
  readonly account: Uint8Array;
  readonly rotations: number;
  readonly n: number;
}

/** An entry of a chat's log (crypto objects spec, rule 381): its number and its id, 0 and 32 zero bytes for none. */
export interface ChatLogPlace {
  readonly n: number;
  readonly id: Uint8Array;
}

/** A message's place in its chat: its number and the running hash after it (crypto objects spec, rule 377), 0 and 32 zero bytes for none. */
export interface ChatRunPlace {
  readonly seq: number;
  readonly run: Uint8Array;
}

/** A statement of an account's line (crypto objects spec, rule 356): its number and its id. */
export interface LinePlace {
  readonly n: number;
  readonly id: Uint8Array;
}

/** A line of an account's as the caller knows it from outside a chat's log (crypto objects spec, rule 381): from its contact pin, or for its own
 * account from its own chain, never from a server's word alone. `id` is its first id, and `statement` the newest statement of it the caller holds,
 * null on purpose for none. `line` has the statements, whole, that lead there from where the log's line ends, when it ends before that one. */
export interface KnownLine {
  readonly account: Uint8Array;
  readonly id: Uint8Array;
  readonly statement: LinePlace | null;
  readonly line?: readonly Uint8Array[];
}

/** A talk card a chat's log took in: its bytes, who put it there, where what its person's card before it signed ends, and the statement of its line
 * it stands at. */
export interface ChatCard {
  readonly card: Uint8Array;
  readonly step: "own" | "brought";
  readonly cut: ChatRunPlace;
  readonly statement: LinePlace;
}

/** A line of an account's in a chat's log: the ids of its statements from number 0, 32 bytes each, one after another; `held`, the highest number at
 * which a caller knew the same statement; and its cards, oldest first. A card at a statement past `held` isn't borne out yet. With `held` null nobody
 * vouched for the line, and its cards have another name: they are there for the check that goes on from this log. Nothing is sealed to one, and no
 * word signed under one is shown. */
export type ChatLine =
  | { readonly ids: Uint8Array; readonly held: number; readonly cards: readonly ChatCard[] }
  | { readonly ids: Uint8Array; readonly held: null; readonly unvouched: readonly ChatCard[] };

/** What a chat's log says of one account: the last statement its entries carry, whole; its lines, the one it has now last, whose last card is its
 * newest; and the first id its own entries give for the other person's line, there only when a caller vouched for this one's. */
export interface ChatPerson {
  readonly account: Uint8Array;
  readonly last: Uint8Array;
  readonly lines: readonly ChatLine[];
  readonly other?: Uint8Array;
}

/** A hash a group's log holds (crypto objects spec, rule 387), and the number of the entry that holds it. */
export interface GroupHash {
  readonly n: number;
  readonly hash: Uint8Array;
}

/** A member of a group at the newest entry of its log (crypto objects spec, rule 385): whether an admin; the number of their `join`, or of
 * `make`; of their newest `invite`, absent for the maker; the first id of their line that the log vouches for; and their newest `make`, `join` or
 * `name`, whose `me` the name they gave themselves is held to. */
export interface GroupMember {
  readonly account: Uint8Array;
  readonly admin: boolean;
  readonly since: number;
  readonly invite?: number;
  readonly first: Uint8Array;
  readonly name: GroupHash;
}

/** An open invite: its number, the admin who signed it, the first id it names, and its time, from which its 30 days count. */
export interface GroupInvited {
  readonly account: Uint8Array;
  readonly invite: number;
  readonly by: Uint8Array;
  readonly first: Uint8Array;
  readonly at: number;
}

/** Who is in a group at the newest entry of its log, and the hash of its name (crypto objects spec, rule 385). */
export interface ChatGroup {
  readonly maker: Uint8Array;
  readonly members: readonly GroupMember[];
  readonly invited: readonly GroupInvited[];
  readonly named: GroupHash;
}

/** A chat's checked log up to its entry `n`, whose id is `id`: what `verifyChatEntries` gives, and takes back to check what comes next. A group's,
 * from `verifyGroupLog`, also says who is in it. */
export interface ChatLog extends ChatLogPlace {
  readonly chat: string;
  readonly accounts: readonly ChatPerson[];
  readonly group?: ChatGroup;
}

/** A name and the salt made with it (crypto objects spec, rule 387), and the number of the entry whose hash it goes with. */
export interface GroupName {
  readonly name: string;
  readonly salt: Uint8Array;
  readonly n: number;
}

/** The names a group's key set carries (crypto objects spec, rule 387): the group's, and its members' own, in increasing order of their accounts. */
export interface GroupNames extends GroupName {
  readonly people: readonly (GroupName & { readonly account: Uint8Array })[];
}

/** Someone a phone draws a chat's alerts from (crypto objects spec, rule 382): the identity key and the number of the newest card that their
 * contact's own device checked, and the name on the newest contact card they gave. */
export interface AlertPerson extends TalkCardName {
  readonly identity: Uint8Array;
  readonly name: string;
}

/** A group a phone draws alerts from (crypto objects spec, rule 388): its name as the phone last opened it, and its members, each with, for one
 * who isn't among the people, their identity key and card number as the phone last checked them in the group's log, and the name they gave
 * themselves. */
export interface AlertGroup {
  readonly chat: string;
  readonly name: string;
  readonly members: readonly {
    readonly account: Uint8Array;
    readonly known?: { readonly identity: Uint8Array; readonly rotations: number; readonly n: number };
    readonly name?: string;
  }[];
}

/** What a chat's alert says (crypto objects spec, rule 382): the first `words` of the message `id` in `chat`, written at `at` by the sender's
 * clock. `name` isn't from the alert: it is the one this person's own device kept for `from`. A group's alert (rule 388) also has `group`: the
 * group's name, and `own`, true when `name` is one a member who isn't a contact gave themselves, which the phone marks as their own word. For
 * such a member whose name the phone hasn't got, `name` is empty: draw them with no name. A direct chat's alert is as it was before groups. */
export interface ChatAlert {
  readonly name: string;
  readonly group?: { readonly name: string; readonly own: boolean };
  readonly words: string;
  readonly from: Uint8Array;
  readonly chat: string;
  readonly id: Uint8Array;
  readonly at: number;
}

/** What a chat's key set says (crypto objects spec, rule 378): its epoch, whose card signed it, whom it is for, each with the box only they
 * open, and the newest log entry it takes in. */
export interface ChatKeySet {
  readonly chat: string;
  readonly epoch: number;
  readonly by: TalkCardName;
  readonly check: Uint8Array;
  readonly to: readonly (TalkCardName & { readonly box: Uint8Array })[];
  readonly log: ChatLogPlace;
  readonly at: number;
  /** A group's alone (rule 386): members it leaves out, each on a line statement of theirs. */
  readonly out?: readonly { readonly account: Uint8Array; readonly n: number; readonly id: Uint8Array }[];
  /** A group's alone: earlier epochs' secrets it hands on, each sealed to that account's card in `to`. */
  readonly missed?: readonly { readonly account: Uint8Array; readonly epoch: number; readonly box: Uint8Array }[];
  /** A group's alone: its names, sealed under the set's secret. */
  readonly name?: Uint8Array;
}

/** What a chat's message says (crypto objects spec, rule 379). `card` is the number of its sender's card whose key signed it. */
export interface ChatMessage {
  readonly chat: string;
  readonly epoch: number;
  readonly from: Uint8Array;
  readonly card: { readonly rotations: number; readonly n: number };
  readonly id: Uint8Array;
  readonly count: number;
  readonly prev: Uint8Array;
  readonly words: string;
  readonly reply?: Uint8Array;
  readonly seen: ChatRunPlace;
  readonly log: ChatLogPlace;
  readonly at: number;
  /** In a group, the accounts it mentions (rule 388). */
  readonly mentions?: readonly Uint8Array[];
}

/** A bundle chain to check: the heads from the genesis, and the verifier's pin, or null when it has none: always given, so every caller says
 * whether it holds one (rule 66). The instance's environment says whether the verifier is a production one; a `production` member throws. */
export interface ChainInput {
  readonly heads: readonly Uint8Array[];
  readonly pinned: Pin | null;
}

/** The environments of the backend API spec; only production refuses dev devices. */
export type Environment = "local" | "preview" | "staging" | "production";

const ENVIRONMENTS: readonly string[] = ["local", "preview", "staging", "production"] satisfies readonly Environment[];

/** What an instance is made for. */
export interface InstanceOptions {
  /** The environment it serves, fixed for its life: a production instance refuses every chain that lists a dev device (crypto objects spec,
   * rule 63), whatever any call says. */
  readonly environment: Environment;
  /** The most bytes one call's arguments may take, as the tape encodes them, from 4 KiB; a call past it throws before any of it reaches the
   * instance. The default keeps an instance to 15 to 17 MiB: right for a Durable Object, whose isolate's 128 MB many objects share. A seal
   * takes 2 KiB less, and 16 bytes for each 64 KiB of the cap, so its envelope opens in one call. */
  readonly maxCallBytes?: number;
  /** Takes the test build, with its test-only inputs and the vector dispatcher, which is refused otherwise: the vector tests' option, never
   * production code's. Never taken for production. */
  readonly allowTestInputs?: boolean;
  /** The server this instance serves, fixed for its life (crypto objects spec, rule 367): the 32-byte key id of the identity key an install
   * pinned (or a person's server's own, on its edge and backend). Every chain it opens, offer it approves and device it reopens must name that
   * server, and every head its devices sign names it. Absent for Sylo's own deployments and an install with no pin. */
  readonly server?: Uint8Array;
  /** `"proven"` when the bundle has the connection proofs' wiring (crypto objects spec, rule 369): the core then marks the install's devices
   * the first time a server proof says the server proves its connections, and from then on they seal only to proven activations. It lets
   * the core tighten, never accept what it would refuse. */
  readonly activations?: "proven";
}

/** An instance's options once checked. */
interface Settings {
  readonly environment: Environment;
  readonly maxCallBytes: number;
  readonly allowTestInputs: boolean;
  readonly server: Uint8Array | null;
  readonly activations: "proven" | null;
}

/** What a server proof that passed says (crypto objects spec, rule 364), checked in the core against the instance's pin and the nonce it kept:
 * the server's key id and fingerprint, and what it states. */
export interface VerifiedServerProof {
  readonly server: Uint8Array;
  readonly identity: Uint8Array;
  readonly fingerprint: string;
  readonly env: "production" | "staging";
  readonly origin: string;
  readonly connect: string;
  readonly api: string;
  readonly release: string;
  readonly apiVersion: string;
  readonly code: "email" | "printed";
  /** The proof's `ext` says the server signs a proof in every `welcome` and `rekey` (rule 369). */
  readonly proves: boolean;
}

/** A server proof the core refused (crypto objects spec, rule 364): the first code of the rule that applies, and for a proof asked over HTTP
 * the one thing the core checked enough to report. Nothing here is read from the refused proof in TypeScript. */
export interface ServerProofRefusal {
  readonly ok: false;
  readonly code: string;
  /** Only beside `server_changed`: the fingerprint of the key the proof verified under, which isn't the pinned one, for the stop screen. */
  readonly fingerprint?: string;
  /** Only beside `wrong_origin`, on an instance with a server: the origin a proof by the pinned key, for this challenge's nonce, names, in rule
   * 363's normal form. It is the server's word, for the person to accept; the next proof is asked there against the same pin. */
  readonly origin?: string;
}

/** What a server's key signs into a proof (crypto objects spec, rule 363); its environment is the signing instance's own. */
export interface ServerProofMembers {
  readonly use: "server" | "connection";
  /** The device's 32-byte nonce. */
  readonly nonce: Uint8Array;
  readonly origin: string;
  readonly connect: string;
  readonly api: string;
  readonly release: string;
  readonly apiVersion: string;
  readonly code: "email" | "printed";
  /** For `use` `"connection"`: the id of the activation key object the frame carries. */
  readonly aud?: Uint8Array;
  /** For `use` `"connection"`: the account of the person's Durable Object. */
  readonly account?: Uint8Array;
  /** The server signs a proof in every `welcome` and `rekey`. */
  readonly proves?: boolean;
}

/** A new server key (crypto objects spec, rule 368): its seed, given out once for the server to keep, its identity, id and fingerprint. */
export interface NewServerKey {
  readonly secret: Uint8Array;
  readonly identity: Uint8Array;
  readonly server: Uint8Array;
  readonly fingerprint: string;
}

/** A new service key: its secret, given out once, and its public key. */
export interface NewServiceKey {
  /** The 32-byte secret, for whoever made the key to store as the edge Worker's secret, then wipe. `importServiceKey` takes it. */
  readonly secret: Uint8Array;
  /** The public key, for the backend's list of service keys (backend API spec, rule 14). */
  readonly publicKey: Uint8Array;
}

/** A scope and one of its epochs. */
export interface ScopeEpoch {
  readonly scope: string;
  readonly epoch: number;
}

/** An epoch entry of a head (crypto objects spec, rule 61), with its key id. */
export interface EpochEntry extends ScopeEpoch {
  readonly kem: number;
  readonly pk: Uint8Array;
  readonly kid: Uint8Array;
  readonly from: number;
}

/** A key entry of a device in a head (rule 58), with its key id. */
export interface KeyEntry {
  readonly role: string;
  readonly alg: string;
  readonly pk: Uint8Array;
  readonly kid: Uint8Array;
}

/** A device entry of a head (rule 57): `dev` for a dev device or a development build's software keys, `soft` for keys its platform keeps in
 * software (rule 244), neither for keys in secure hardware. */
export interface DeviceEntry {
  readonly id: Uint8Array;
  readonly dev: boolean;
  readonly soft: boolean;
  readonly keys: readonly KeyEntry[];
}

/** What a platform device's entry says of keys its platform made in software (rules 57 and 244): `soft`, which every verifier accepts, or
 * `dev`, a development build's, which production refuses. A device in secure hardware carries neither. */
export type DeviceMarker = "soft" | "dev";

/** A chain's last head: what it lists, all public. */
export interface ChainHead extends ChainSummary {
  readonly at: number;
  readonly identity: Uint8Array;
  readonly wrap: Uint8Array | null;
  readonly devices: readonly DeviceEntry[];
  readonly scopes: readonly EpochEntry[];
  /** The vault's security version the head carries (crypto objects spec, rule 120), which every head after it carries on; null for none. */
  readonly vault: number | null;
}

/** A request's body: its bytes, or their SHA-256 (`bodyDigest`, 32 bytes) when the body is hashed as it streams and never held whole. What
 * is signed or digested holds only the SHA-256 (backend API spec, rule 12; crypto objects spec, rule 96), so both give the same. Exactly one,
 * as the caller's own member. */
export type RequestBody = { readonly body: Uint8Array } | { readonly bodyDigest: Uint8Array };

/** A service request the edge signs (backend API spec, rule 12), in the environment of the instance that holds the key. */
export type ServiceRequest = ServiceRequestHeaders & RequestBody;

/** Everything of a service request the edge signs but its body and its environment, which is the instance's. */
export interface ServiceRequestHeaders {
  /** `Sylo-Key`. */
  readonly key: string;
  readonly method: string;
  readonly target: string;
  /** `Sylo-Account`, as sent: base64url of the account id. */
  readonly account: string;
  /** `Sylo-Intent`, as sent, when the request has one. */
  readonly intent?: string;
  /** `Sylo-Time`, as sent: decimal milliseconds. */
  readonly time: string;
  /** `Sylo-Nonce`, as sent. */
  readonly nonce: string;
}

/** A service request as the backend received it, checked as the instance's environment's backend checks one (rule 15). */
export type ReceivedServiceRequest = ReceivedServiceHeaders & RequestBody;

/** Where the edge saw a joining device or browser come from, as Cloudflare's lookup gave it, for a place token (backend API spec, rule 141). */
export interface PlaceRequest {
  /** The name of the edge's service key that signs it, as the backend's list names it. */
  readonly key: string;
  /** The edge's clock, in milliseconds. */
  readonly at: number;
  /** Two characters from A to Z and 0 to 9: Cloudflare's country code, `XX` when it gives none, `T1` for Tor. */
  readonly country: string;
  /** Cloudflare's region and city, when it gives them: one that isn't 1 to 64 code points with no control character is left out. */
  readonly region?: string;
  readonly city?: string;
}

/** A place token as the edge answers `GET /v1/place` and a joiner passes it on (rule 141): JSON as it stands. */
export interface PlaceToken {
  readonly country: string;
  readonly region?: string;
  readonly city?: string;
  readonly at: number;
  readonly key: string;
  /** base64url of the Ed25519 signature. */
  readonly sig: string;
}

/** One of the backend's service keys by name (rule 14), with whose it is: only the edge's signs place tokens. */
export interface NamedServiceKey {
  readonly pk: Uint8Array;
  readonly caller: "edge" | "keyrelease";
}

/** What a verified place token says (rule 141). */
export interface VerifiedPlace {
  readonly country: string;
  readonly region: string | null;
  readonly city: string | null;
}

/** What joins in a pairing (crypto objects spec, rule 105): a new device, or a browser. */
export type PairingKind = "device" | "browser";

/** The terms of a pairing as the backend relays them to the side that types or scans its code (rule 106): the code's secret is the person's. */
export interface PairingTerms {
  readonly kind: PairingKind;
  /** Who made the pairing and shows its code. */
  readonly initiator: "joiner" | "approver";
  /** When its code stops working, as the initiator made it. */
  readonly exp: number;
  /** The pairing id, 16 bytes. */
  readonly pairing: Uint8Array;
}

/** What a joiner's offer says, as the approver opened it (rule 110): a device's entry or a browser's session key, and its label. */
export interface OpenedOffer {
  readonly label: string;
  readonly device: TapeMap | null;
  readonly browser: Uint8Array | null;
  /** A browser's only: the offer asks for a hands grant (rules 109 and 200), not a web grant. */
  readonly hands: boolean;
  /** A hands offer's only: the extension accepts a grant that lasts (rule 264); an approver signs one only when it says so. */
  readonly lasting: boolean;
  /** A hands offer's only: the extension accepts a grant a full device's background key signed (rule 112, from 1.35); an approver signs one only when it says so. */
  readonly background: boolean;
  /** A web entry's only (rule 110): what the person is asked to approve, once the core has checked the passkey's `web-join`: the scopes the device
   * would hold, whether its passkey may sync to their other computers (`be`) and whether it was synced when it signed (`bs`), and when the entry ends. */
  readonly web: OpenedWebOffer | null;
}

/** What a checked `web-join` asks for (rules 254 and 259). */
export interface OpenedWebOffer {
  readonly scopes: readonly string[];
  readonly be: boolean;
  readonly bs: boolean;
  readonly until: number;
}

/** What `Pairing.webJoin` gives the key page to have the passkey sign (rules 246, 248 and 254). */
export interface WebJoinMade {
  /** The web entry the head will list, as a map: a new device id and recipient made in the core, the background and passkey keys, `until`. */
  readonly entry: TapeMap;
  /** The `web-join`'s body, which the passkey signs. */
  readonly body: Uint8Array;
  /** The `WebAuthn` challenge to ask the passkey to sign it with: the base64url of `H(T("sylo/v1/signed", body))`. */
  readonly challenge: string;
}

/**
 * What a joiner's transfer gave it (rule 112): a device of the account, with the chain to the head that lists it and that head's bytes, which
 * the joiner posts (`post_bundle_head`), a web entry's device holding the scope secrets it asked for and never the account key, or a browser's grant.
 */
export type JoinedPairing =
  | {
      readonly joined: "device";
      readonly device: PlatformDevice | DevDevice;
      readonly chain: BundleChain;
      readonly summary: ChainSummary;
      readonly head: Uint8Array;
    }
  | {
      readonly joined: "web";
      /** The web device, in the instance: the recipient secret it made and the secret of each epoch of the scopes it asked for. No call returns one. */
      readonly webDevice: WebDevice;
      readonly chain: BundleChain;
      readonly summary: ChainSummary;
      readonly head: Uint8Array;
      /** The scope epochs it holds, in scope order. */
      readonly scopes: readonly ScopeEpoch[];
    }
  | {
      readonly joined: "browser";
      readonly account: Uint8Array;
      readonly grant: Uint8Array;
      readonly id: Uint8Array;
      readonly exp: number;
      /** Whether the grant is a web intent or a hands intent (rule 200). */
      readonly kind: "web" | "hands";
      /** A hands grant's only: the account's signed head the approver held, which the extension pins (rule 112). */
      readonly head: Uint8Array | null;
      /** A hands grant's label for the computer, if it carries one. */
      readonly label: string | null;
      /** A hands grant's only: `head` as the pin the extension keeps (rule 66): the account, the head's `seq` and its id. To take a newer head it
       * checks every head from the genesis, as the Durable Object relays them, against this pin with `openChain` (rule 203). */
      readonly pin: Pin | null;
    };

/** A request whose digest a request proof or an activation request signs (crypto objects spec, rule 96), in the instance's environment. */
export type DigestedRequest = { readonly method: string; readonly target: string } & RequestBody;

/** Everything of a received service request but its body and its environment, which is the instance's. */
export interface ReceivedServiceHeaders {
  /** The service public keys, 32 bytes each, by name. */
  readonly keys: Readonly<Record<string, Uint8Array>>;
  /** The backend's clock, in milliseconds. */
  readonly now: number;
  readonly method: string;
  readonly target: string;
  /** Every value of each header, by lowercase name, in the order they came. */
  readonly headers: Readonly<Record<string, readonly string[]>>;
  /** Nonces already accepted, for callers without a store of their own, or an empty list; the backend's real check is its atomic insert of
   * `nonce`. Always given, so no caller leaves its replay check out by leaving the member out. */
  readonly seen: readonly Uint8Array[];
}

/** What a verified service request acts for. */
export interface VerifiedServiceRequest {
  readonly key: string;
  readonly account: string;
  readonly accountId: Uint8Array;
  readonly intent: string | null;
  /** `Sylo-Nonce`'s 16 bytes, which the backend inserts into its shared store, refusing `replayed_request` if it is there. */
  readonly nonce: Uint8Array;
  readonly time: number;
}

/** The object types of the crypto objects spec's rule 48, and the backend API spec's Unlock Log entry body. */
export type ObjectType =
  | "envelope"
  | "activation-key"
  | "scope-keys"
  | "ark"
  | "action"
  | "bundle"
  | "connection"
  | "intent"
  | "approval"
  | "receipt"
  | "request-proof"
  | "activation-request"
  | "cancel"
  | "unlock-log-entry"
  | "device-change"
  | "pair-box"
  | "pair-offer"
  | "pair-transfer"
  | "companion"
  | "hands"
  | "vault-item"
  | "fill-key"
  | "fill"
  | "host-fill-key"
  | "voice-consent"
  | "transcendence"
  | "allowances"
  | "preapproval"
  | "preapproval-renewal"
  | "host-proof"
  | "remote-grant"
  | "web-join"
  | "web-unlock"
  | "web-resume"
  | "home"
  | "home-ticket"
  | "tunnel-proof"
  | "channel-proof"
  | "home-move"
  | "home-receipt"
  | "home-manifest"
  | "lock-open"
  | "lock-put"
  | "lock-pw"
  | "trust"
  | "rotate"
  | "peer-card"
  | "peer-item"
  | "contact-pin"
  | "peer-line"
  | "server-proof"
  | "talk-card"
  | "chat-keys"
  | "chat-message"
  | "chat-removal"
  | "chat-card"
  | "chat-member"
  | "chat-alert";

/** A verified lock statement (crypto objects spec, rule 306): its id, the device and role that signed it and its window. */
export interface VerifiedLockStatement {
  readonly id: Uint8Array;
  readonly device: Uint8Array;
  readonly role: string;
  readonly nbf: number;
  readonly exp: number;
}

function verifiedLockStatement(results: TapeMap): VerifiedLockStatement {
  return { id: bytes(results.id), device: bytes(results.device), role: text(results.role), nbf: number(results.nbf), exp: number(results.exp) };
}

/** A verified home ticket (crypto objects spec, rule 269): the home device's background key vouching for its runtime's activation. */
export interface VerifiedHomeTicket {
  readonly id: Uint8Array;
  readonly device: Uint8Array;
  readonly activation: Uint8Array;
  readonly activationId: Uint8Array;
  /** The activation's channel key: the responder's static key of every channel to it (rule 272). */
  readonly key: Uint8Array;
  readonly at: number;
  readonly exp: number;
}

/** Who a verified channel proof says opened a home channel (rule 274): one of the person's devices, or a browser under a web or hands grant. */
export type ChannelOpener =
  | { readonly by: "device"; readonly device: Uint8Array; readonly role: string }
  | {
      readonly by: "grant";
      readonly grant: Uint8Array;
      readonly kind: string;
      readonly scopes: readonly ScopeEpoch[];
      readonly exp: number;
      readonly device: Uint8Array;
      readonly role: string;
    };

/** A verified move statement (rule 279): where it takes the Sylo, a device's id or `"cloud"`, and who signed it. */
export interface VerifiedHomeMove {
  readonly id: Uint8Array;
  readonly to: Uint8Array | "cloud";
  readonly device: Uint8Array;
  readonly role: string;
  readonly exp: number;
}

/** A mailbox item's one-turn intent that verified with its item (rule 289): the intent's id, who signed it and its `exp`. */
export interface VerifiedMailboxItem {
  readonly id: Uint8Array;
  readonly device: Uint8Array;
  readonly role: string;
  readonly exp: number;
}

/** What a manifest says of its package once its signature checked, with no key and no part (rule 283's steps 1 to 6). */
export interface CheckedManifest {
  readonly package: Uint8Array;
  readonly purpose: "backup" | "move";
  /** The move statement's id, for a move's package; null for a backup's. */
  readonly move: Uint8Array | null;
  readonly seq: number;
  readonly storage: number;
  /** How many parts it lists. */
  readonly parts: number;
}

/** One file a package's file list names (rule 286): its SHA-256 and its length. */
export interface PackageFile {
  readonly hash: Uint8Array;
  readonly size: number;
}

/** What a manifest says of one part (rule 283): its length and SHA-256, which an exporter that sends a package part by part keeps of each. */
export interface PackagePartSum {
  readonly size: number;
  readonly hash: Uint8Array;
}

/** A package's file list (rule 286) and the manifest's `files` for it. */
export interface PackageFileList {
  readonly bytes: Uint8Array;
  readonly count: number;
  readonly size: number;
  readonly hash: Uint8Array;
}

/** A package whose manifest and file list checked (rules 283 and 288), being opened part by part: its id, its signer's count, the storage
 * version it holds, how many parts it lists, and its file list's entries, each file still to be checked with `checkPackageFile` (none for a
 * package with no files). */
export interface BegunPackage {
  readonly opening: PackageOpening;
  readonly package: Uint8Array;
  readonly seq: number;
  readonly storage: number;
  readonly parts: number;
  readonly files: readonly PackageFile[];
}

/** What an importer expects of a package (rule 283): its purpose, for a move the statement it verified, and for a move to a computer the
 * activation key object of the cloud activation that exported it, whose signing key signs the manifest. */
export interface ExpectedPackage {
  /** From version 1.44, `back`: a Sylo brought back to the cloud takes the home's backup or move of any statement (rule 283, step 6). */
  readonly purpose: "backup" | "move" | "back";
  readonly move?: Uint8Array;
  readonly signer?: Uint8Array;
}

/** The signed objects a device signs. */
export type DeviceSigned =
  | "connection"
  | "request-proof"
  | "intent"
  | "cancel"
  | "approval"
  | "device-change"
  | "voice-consent"
  | "transcendence"
  | "view-offer"
  | "preapproval"
  | "preapproval-renewal"
  | "remote-grant"
  | "host-proof"
  | "home"
  | "home-ticket"
  | "tunnel-proof"
  | "channel-proof"
  | "home-move"
  | "home-receipt"
  | "home-manifest"
  | "lock-open"
  | "lock-put"
  | "lock-pw"
  | "trust"
  | "rotate"
  | "contact-pin"
  | "peer-line";

/** A device key's role (crypto objects spec, rule 31). */
export type KeyRole = "background" | "biometric" | "passcode";

/** One of a platform device's keys, as the platform made it: its role and its public half, 65 bytes (`0x04`, x and y). */
export interface PlatformKey {
  readonly role: KeyRole;
  readonly pk: Uint8Array;
}

/** What a platform device's key is to sign for an object: `message`, which ES256 hashes once with SHA-256 (rule 15), and the object's `body`,
 * which `finish` takes back with the platform's signature. */
export interface Prepared {
  readonly body: Uint8Array;
  readonly message: Uint8Array;
}

/** A decoded object: its map (a signed object's body, an envelope's header), its signature, its id and an envelope's header length. */
export interface DecodedObject {
  readonly object: TapeMap;
  /** A plain signed object's signature over its body (rule 46); null for a passkey-signed object or an unsigned one. */
  readonly sig: Uint8Array | null;
  /** A passkey-signed object's signature and assertion (rule 248), which only `verify_passkey` checks; null for any other. */
  readonly passkey: PasskeySignature | null;
  readonly id: Uint8Array;
  readonly headerLength: number;
}

/** What a passkey-signed object carries beside its body (rule 248): the assertion's signature, `authenticatorData` and `clientDataJSON`. */
export interface PasskeySignature {
  readonly sig: Uint8Array;
  readonly ad: Uint8Array;
  readonly cd: Uint8Array;
}

/** What a verified unlock statement says (crypto objects spec, rule 295): the web entry whose passkey signed it, the statement's id (which
 * the edge keeps once the statement is spent), when it was made and when it stops counting, and the passkey's BE and BS flags (rule 249). */
export interface VerifiedUnlock {
  readonly device: Uint8Array;
  readonly id: Uint8Array;
  readonly at: number;
  readonly until: number;
  readonly be: boolean;
  readonly bs: boolean;
}

/** The device and key role that signed an object. */
export interface SignedBy {
  readonly device: Uint8Array;
  readonly role: string;
}

/** What a verified request proof tells its verifier (crypto objects spec, rule 95). */
export interface VerifiedRequestProof extends SignedBy {
  readonly at: number;
  readonly nonce: Uint8Array;
}

/** A cancel record a verifier keeps (crypto objects spec, rule 98): an intent by its id, or a routine or a task by its id. */
export type CancelRecord = { readonly intent: Uint8Array } | { readonly routine: string } | { readonly task: string };

/** The role a verifier plays when it checks an intent (crypto objects spec, rule 70, step 10). */
export type IntentRole = { readonly as: "activation"; readonly activation: Uint8Array } | { readonly as: "background" } | { readonly as: "reader" };

/** A verified intent (rule 70): its id and root, what it names and allows, and who signed it. */
export interface VerifiedIntent extends SignedBy {
  readonly id: Uint8Array;
  /** The intent itself, or for a renewal, the intent it renews: whose budgets count its reads and releases. */
  readonly root: Uint8Array;
  readonly renews: Uint8Array | null;
  readonly kind: string;
  readonly scopes: readonly ScopeEpoch[];
  readonly nbf: number;
  readonly exp: number;
  readonly reads: number | null;
  readonly releases: number | null;
  readonly aud: Uint8Array | null;
  readonly routine: string | null;
  readonly task: string | null;
  /** A web or hands intent's browser session key (rules 116 and 200): 65 bytes, uncompressed; null for every other kind. */
  readonly browser: Uint8Array | null;
  /** A hands intent's label for the computer, if it carries one; null for every other kind. */
  readonly label: string | null;
}

/** What a verified activation request tells the backend (rule 104). */
export interface VerifiedActivationRequest {
  /** The id of the activation key object. */
  readonly activation: Uint8Array;
  readonly at: number;
  readonly nonce: Uint8Array;
}

/** A verified cancel statement (rules 98 and 101): its id, what it names, and who signed it. */
export interface VerifiedCancel {
  readonly id: Uint8Array;
  readonly names: "intent" | "routine" | "task" | "reset" | "device";
  /** The intent's or reset's id, or the routine's or task's. */
  readonly target: Uint8Array | string;
  /** The signing device; null for the identity key, which only a reset's cancel may be signed by, and, on a chain with a trusted signer,
   * for the recovery signing key and for a trusted `biometric` key the last head no longer lists (rule 342). */
  readonly device: Uint8Array | null;
  /** The key's role; `identity` for the identity key and `recovery` for the recovery signing key. */
  readonly role: string;
}

/** What a verified approval tells the command handler (rule 78). */
export interface VerifiedApproval extends SignedBy {
  readonly id: Uint8Array;
  readonly count: number;
}

/** What a verified host proof tells the person's Sylo (crypto objects spec, rule 240): its id, the device and its background key, and when
 * the device made it, which the Sylo keeps with the host's link as the last proof it took (rule 241). */
export interface VerifiedHostProof extends SignedBy {
  readonly id: Uint8Array;
  readonly at: number;
}

/** What a Remote grant says, read with no check of who signed it (crypto objects spec, rule 309): `signer` is the key id of the key that signed it. */
export interface DecodedRemoteGrant {
  readonly id: Uint8Array;
  readonly account: Uint8Array;
  readonly bundle: Uint8Array;
  readonly on: boolean;
  readonly seq: number;
  readonly nbf: number;
  readonly signer: Uint8Array;
}

/** What a verified Remote grant tells the host (rule 309). */
export interface VerifiedRemoteGrant extends SignedBy {
  readonly id: Uint8Array;
  readonly on: boolean;
  readonly seq: number;
  readonly nbf: number;
}

/** The members a Remote grant's signer gives (rule 308): the account, the newest head it verified, whether Remote is on, a `seq` one more than the
 * newest grant it has seen (at least 1) and its clock. */
export interface RemoteGrantMembers {
  readonly account: Uint8Array;
  readonly bundle: Uint8Array;
  readonly on: boolean;
  readonly seq: number;
  readonly nbf: number;
}

/** A Transcendence envelope's call part (crypto objects spec, rule 166): calls a day (1 to 10), the longest each may last (1 to 15 minutes),
 * whether a call may speak in the person's own voice, and whether it may give facts beyond their name and the topic. */
export interface CallCaps {
  readonly perDay: number;
  readonly minutes: number;
  readonly own: boolean;
  readonly share: boolean;
}

/** What a verified voice consent tells the person's Sylo (rule 165): who signed it, when the person agreed, and how long the recording runs. */
export interface VerifiedConsent extends SignedBy {
  readonly id: Uint8Array;
  readonly at: number;
  readonly ms: number;
}

/** What a verified Transcendence envelope tells the person's Sylo (rule 168): its id, which each use is recorded under, who signed it, its
 * times and its call part. */
export interface VerifiedEnvelope extends SignedBy {
  readonly id: Uint8Array;
  readonly nbf: number;
  readonly exp: number;
  readonly call: CallCaps;
}

/** Why an envelope doesn't cover a call (rule 169), the first that holds: from version 1.28 a number the person allowed first (rule 263). */
export type Uncovered = "line" | "own" | "share" | "minutes" | "per_day";

/** Why none of a routine's allowances covers an action (crypto objects spec, rule 218): the furthest step one of them failed at. */
export const ROUTINE_UNCOVERED = ["outside", "none", "command", "target", "fields", "recipients", "attachments", "per_run", "per_day"] as const;
export type RoutineUncovered = (typeof ROUTINE_UNCOVERED)[number];

/** The uses under one routine allowance so far: in this run, and since the start of the day in the routine's zone (rule 218). */
export interface RoutineUses {
  readonly run: number;
  readonly day: number;
}

/** What rule 218 tells: the root intent's id, and the covering allowance's index, or why none covers the action. */
export type RoutineCoverage = { readonly intent: Uint8Array } & (
  | { readonly covers: true; readonly allowance: number }
  | { readonly covers: false; readonly why: RoutineUncovered }
);

/** What a verified pre-approval tells (crypto objects spec, rule 222): its id, which every use is counted under, who signed it, the connected
 * account it covers, that account's permissions version when the person signed, its cap a day, when the person signed (`first`, from
 * which the 30 days run), and the window in force: its renewal's when one was given. */
export interface VerifiedPreapproval extends SignedBy {
  readonly id: Uint8Array;
  readonly connection: string;
  readonly perms: number;
  readonly perDay: number;
  readonly first: number;
  readonly nbf: number;
  readonly exp: number;
}

/** Why a pre-approval doesn't cover an action (rule 223), the first that holds. */
export const PREAPPROVAL_UNCOVERED = ["outside", "connection", "permissions", "kind", "attachments", "per_day"] as const;
export type PreapprovalUncovered = (typeof PREAPPROVAL_UNCOVERED)[number];

/** What rule 223 tells: the verified pre-approval, and whether it covers the action or why not. */
export type PreapprovalCoverage = { readonly preapproval: VerifiedPreapproval } & (
  | { readonly covers: true }
  | { readonly covers: false; readonly why: PreapprovalUncovered }
);

/** A recording part opened (rule 173): its id, the segments' audio joined in order, and how many segments it holds. */
export interface OpenedPart {
  readonly part: Uint8Array;
  readonly audio: Uint8Array;
  readonly segments: number;
}

/** A verified receipt's id and place in the account's chain of receipts (rule 87). */
export interface VerifiedReceipt {
  readonly id: Uint8Array;
  readonly seq: number;
}

/** What an Unlock Log entry's body says (backend API spec, rule 76), for the entries the backend and your Sylo write. */
export type LogEvent =
  | { readonly event: "read" | "write"; readonly intent: Uint8Array; readonly items: readonly LogItem[] }
  | { readonly event: "release"; readonly receipt: Uint8Array };

/** A record version or a blob a `read` or `write` entry names (rule 77). */
export type LogItem =
  | { readonly scope: string; readonly kind: string; readonly id: string; readonly version: number }
  | { readonly scope: string; readonly blob: string };

/** A log's head or a log pin: an entry's `seq` and hash. */
export interface LogHead {
  readonly seq: number;
  readonly hash: Uint8Array;
}

/**
 * A fork as the core found it (backend API spec, rule 73): the entry whose hash the device holds, that hash and the one now given for it, and
 * when an entry's carried log pin showed it, that entry, the key that signed the pin and whether the last head still lists that key.
 */
export interface LogFork {
  readonly seq: number;
  readonly held: Uint8Array;
  readonly served: Uint8Array;
  readonly pin: { readonly entry: number; readonly by: Uint8Array; readonly current: boolean } | null;
}

/** A device's check of a page of its log: the new log pin, or the code it refused with and, for a `log_fork`, what found it. */
export type CheckedLog = { readonly ok: true; readonly pin: LogHead | null } | { readonly ok: false; readonly code: string; readonly fork: LogFork | null };

/**
 * What became of a known key some head listed (rule 73): its device, whether the last head lists the key and the device, and the first
 * head after its last listing that doesn't list it, with that head's `at`.
 */
export interface KeyHistory {
  readonly device: Uint8Array;
  readonly current: boolean;
  readonly deviceListed: boolean;
  readonly unlisted: { readonly seq: number; readonly at: number } | null;
}

/** An entry as a device checks a page of its log (rule 72), with what opening its envelope showed of a carried log pin. */
export interface ServedEntry {
  readonly seq: number;
  readonly at: number;
  readonly writer: string;
  readonly prev: Uint8Array | null;
  readonly envelope: Uint8Array;
  readonly pin?: LogHead;
  readonly pinSigned?: boolean;
  readonly pinSigner?: { readonly by: Uint8Array; readonly current: boolean };
}

/** A restore's hand-off as it reaches the device (rule 41). */
export interface Handoff {
  readonly request: Uint8Array;
  readonly records: readonly { readonly scope: string; readonly kind: string; readonly id: string; readonly version: number; readonly envelope: Uint8Array }[];
  readonly blobs: readonly { readonly id: string; readonly scope: string; readonly digest: Uint8Array }[];
  readonly sig: Uint8Array;
}

/** What a device may open under a dropped epoch from a hand-off it took. */
export interface HandedItems {
  readonly records: readonly { readonly scope: string; readonly kind: string; readonly id: string; readonly version: number; readonly digest: Uint8Array }[];
  readonly blobs: readonly { readonly id: string; readonly scope: string; readonly digest: Uint8Array }[];
}

/** An envelope's context (crypto objects spec, rule 35): names to integers, text or bytes, with a `use`. */
export type Context = Readonly<Record<string, number | string | Uint8Array>>;

/** What an opened envelope gives. */
export interface Opened {
  readonly plaintext: Uint8Array;
  readonly authenticated: boolean;
}

/** How a login signs in other than with its password, which a login with no `method` does (crypto objects spec, rule 122): with another account
 * (`social`, named by `provider`), with a code or link emailed to it, or with a passkey. */
export type SignInMethod = "social" | "email" | "passkey";

/** A login's or a never-fill site's own members (crypto objects spec, rule 122), which a device seals as a vault item: the core adds the
 * account, the record's id and version, the schema and when it was written. A login holds a username, a password or both. `ext` is an item's
 * extensions, kept as a device read them. */
export type VaultItemContents =
  | {
      readonly kind: "login";
      readonly origins: readonly string[];
      readonly password?: string;
      readonly method?: SignInMethod;
      /** Who the account is with, only for the `social` method: 1 to 40 code points. */
      readonly provider?: string;
      readonly username?: string;
      readonly title?: string;
      readonly note?: string;
      readonly allow?: "site";
      readonly ext?: TapeMap;
    }
  | { readonly kind: "never-fill"; readonly host: string; readonly ext?: TapeMap }
  /** The Locked folder's lock (rule 303): its id, key id and secret `ls`, which every full device reads through the vault. Use `lockMake` for the values. */
  | { readonly kind: "lock"; readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array; readonly ext?: TapeMap };

/** A card's own members (crypto objects spec, rule 148), which a device seals as a vault item of the kind `card`: the core adds the rest, as
 * for a login. `number` is 12 to 19 digits whose last is the Luhn check digit of the others; no member may name the card's code (`card_code`). */
export interface CardContents {
  readonly number: string;
  readonly month: number;
  readonly year: number;
  readonly name: string;
  readonly address?: CardAddress;
  readonly title?: string;
  readonly ext?: TapeMap;
}

/** A card's billing address (crypto objects spec, rule 148): `country` is two letters from `A` to `Z`. */
export interface CardAddress {
  readonly line1: string;
  readonly city: string;
  readonly country: string;
  readonly line2?: string;
  readonly region?: string;
  readonly postal?: string;
}

/** A card's brand, read from its number's first digits (rule 151): it labels the card and decides nothing. */
export type CardBrand = "visa" | "mastercard" | "amex" | "discover" | "jcb" | "diners" | "unionpay" | "other";

/** A vault item a device opened (rule 123): its record's id and version, when a device wrote it, and its kind's members, null where absent. */
export type VaultItem =
  | {
      readonly kind: "login";
      readonly item: string;
      readonly version: number;
      readonly at: number;
      readonly origins: readonly string[];
      readonly password: string | null;
      readonly method: SignInMethod | null;
      readonly provider: string | null;
      readonly username: string | null;
      readonly title: string | null;
      readonly note: string | null;
      readonly allow: "site" | null;
      readonly ext: TapeMap | null;
    }
  | { readonly kind: "never-fill"; readonly item: string; readonly version: number; readonly at: number; readonly host: string; readonly ext: TapeMap | null }
  /** The lock a device opened (rule 303): `ls` is the secret, which the caller keeps only behind the device's check and wipes when Locked closes. */
  | {
      readonly kind: "lock";
      readonly item: string;
      readonly version: number;
      readonly at: number;
      readonly lock: Uint8Array;
      readonly kid: Uint8Array;
      readonly ls: Uint8Array;
      readonly ext: TapeMap | null;
    };

/** A card a device opened whole (rule 150), for the person to see it on that device: its record's place, its members, null where absent. */
export interface CardItem {
  readonly item: string;
  readonly version: number;
  readonly at: number;
  readonly number: string;
  readonly month: number;
  readonly year: number;
  readonly name: string;
  readonly address: CardAddress | null;
  readonly title: string | null;
  readonly ext: TapeMap | null;
}

/** What a device's screens and sign-in cards show of a vault item (rules 142 and 195): a login's place, time, origins, username, title, how it
 * signs in and allowance, never its password or note; a never-fill item whole. */
export type VaultLabels =
  | {
      readonly kind: "login";
      readonly item: string;
      readonly version: number;
      readonly at: number;
      readonly origins: readonly string[];
      readonly username: string | null;
      readonly title: string | null;
      readonly method: SignInMethod | null;
      readonly provider: string | null;
      readonly hasPassword: boolean;
      readonly allow: "site" | null;
      /** Who answers a sign-in with it, when the login says (rule 122, `ext.fills`): `ask` the person first, `own` the person's Sylo on its own; null where it says nothing. */
      readonly fills: LoginFills | null;
    }
  | { readonly kind: "never-fill"; readonly item: string; readonly version: number; readonly at: number; readonly host: string; readonly ext: TapeMap | null };

/** What a login's `ext.fills` may hold (rule 122): `ask` the person is asked first, `own` the person's Sylo answers on its own. */
export type LoginFills = "ask" | "own";

/** What a login or seed takes in of an origin (crypto objects spec, rule 181): `exact`, one of its origins; `site`, its allowance; `sibling`,
 * an origin of the same registrable domain nothing allows yet, where a device may ask the person (rule 182); `none`. */
export type OriginMatch = "exact" | "site" | "sibling" | "none";

/** What a key URI or a typed key says of a seed (rule 175), for the person to check before adding it: never its secret, which the core
 * reads again from the same text when it seals the seed (`sealOtp`). Issuer and account are null where the text has none a seed could hold. */
export interface KeyUriLabels {
  readonly algorithm: "sha1" | "sha256" | "sha512";
  readonly digits: number;
  readonly period: number;
  readonly issuer: string | null;
  readonly username: string | null;
}

/** The person's own choices for a seed (rule 174): where its code may be filled, an allowance over their registrable domain, what they call
 * it and the login it goes with (a `login` record's id). Its secret, hash, length, step, issuer and account come from the key URI or key. */
export interface SeedChoices {
  readonly origins: readonly string[];
  readonly allow?: "site";
  readonly title?: string;
  readonly login?: string;
  readonly ext?: TapeMap;
}

/** What a device's screens and sign-in cards show of a seed (rule 179): its place, time, origins, length, step, allowance and labels, never
 * its secret or hash; null where absent. */
export interface SeedLabels {
  readonly kind: "otp";
  readonly item: string;
  readonly version: number;
  readonly at: number;
  readonly origins: readonly string[];
  readonly digits: number;
  readonly period: number;
  readonly allow: "site" | null;
  readonly issuer: string | null;
  readonly username: string | null;
  readonly title: string | null;
  readonly login: string | null;
}

/** What a device's card list and payment card show of a card (rule 150): its brand, last four, expiry, name and title, never its number or
 * address. */
export interface CardLabels {
  readonly item: string;
  readonly version: number;
  readonly at: number;
  readonly brand: CardBrand;
  readonly last4: string;
  readonly month: number;
  readonly year: number;
  readonly name: string;
  readonly title: string | null;
}

/** The kind of field the box's filler types into (crypto objects spec, rule 128): a `password` field takes a login, a `code` field a code. */
export type FillField = "password" | "code";

/** What a device seals for one fill (rule 126): the frames' origins and the top-level page's origin the request named, an `exp` after the
 * device's clock by at most 10 minutes, and a login (with the vault record's id as `item` when it came from the vault) or a code. */
export type FillContents =
  | {
      readonly kind: "login";
      readonly origins: readonly string[];
      readonly top: string;
      readonly exp: number;
      /** A login with no password fills its username alone. */
      readonly password?: string;
      readonly username?: string;
      readonly item?: string;
    }
  | { readonly kind: "code"; readonly origins: readonly string[]; readonly top: string; readonly exp: number; readonly code: string };

/** What the filler opened from a seal, for the one call that types it (rule 128). */
export type OpenedFill =
  | { readonly kind: "login"; readonly username: string | null; readonly password: string | null; readonly item: string | null }
  | { readonly kind: "code"; readonly code: string };

/** A fill key a device checked (rule 125, and the client protocol's rule 592): its id, which a fill names, its key id, its run and start. */
export interface CheckedFillKey {
  readonly id: Uint8Array;
  readonly kid: Uint8Array;
  readonly run: string;
  readonly start: string;
}

/** An extension's signed fill key a device checked (crypto objects spec, rule 206): the fill key to seal to, as `checkFillKey` and `sealFill`
 * take one (`key`, its `id` and `kid`, its `run` and `start`), when the signed key ends (`keyExp`), and the hands grant it stands under, as
 * `verifyIntent` gives one: the device that approved it (`grant.device`, `grant.role`), its `label` and its `exp`. */
export interface VerifiedHostFillKey {
  readonly key: Uint8Array;
  readonly id: Uint8Array;
  readonly kid: Uint8Array;
  readonly run: string;
  readonly start: string;
  readonly keyExp: number;
  readonly grant: VerifiedIntent;
}

function vaultContents(contents: VaultItemContents): TapeMap {
  const ext = own(contents, "ext");
  const extensions: TapeMap = ext === undefined ? {} : { ext: { ...ext } };
  if (contents.kind === "login") {
    const optional = (name: "username" | "password" | "method" | "provider" | "title" | "note" | "allow"): TapeMap => {
      const value = own(contents, name);
      return value === undefined ? {} : { [name]: value };
    };
    const origins = [...required(contents, "origins", "a login's origins")];
    return {
      origins,
      ...optional("password"),
      ...optional("username"),
      ...optional("method"),
      ...optional("provider"),
      ...optional("title"),
      ...optional("note"),
      ...optional("allow"),
      ...extensions,
    };
  }
  if (contents.kind === "never-fill") {
    return { host: required(contents, "host", "a never-fill site's host"), ...extensions };
  }
  if (contents.kind === "lock") {
    return {
      lock: required(contents, "lock", "a lock's id"),
      kid: required(contents, "kid", "a lock's key id"),
      ls: required(contents, "ls", "a lock's secret"),
      ...extensions,
    };
  }
  throw new SyloCryptoError("a vault item is a login, a never-fill site or a lock");
}

function cardContents(contents: CardContents): TapeMap {
  const address = own(contents, "address");
  const title = own(contents, "title");
  const ext = own(contents, "ext");
  const card: TapeMap = {
    number: required(contents, "number", "a card's number"),
    month: required(contents, "month", "the month a card expires"),
    year: required(contents, "year", "the year a card expires"),
    name: required(contents, "name", "the name on a card"),
  };
  const optional = { ...(address === undefined ? {} : { address: { ...address } }), ...(title === undefined ? {} : { title }) };
  return { ...card, ...optional, ...(ext === undefined ? {} : { ext: { ...ext } }) };
}

function cardItem(value: TapeValue | undefined): CardItem {
  const item = map(value);
  if (item.kind !== "card") {
    throw new SyloCryptoError("the core gave a vault item that isn't a card");
  }
  return {
    item: text(item.item),
    version: number(item.version),
    at: number(item.at),
    number: text(item.number),
    month: number(item.month),
    year: number(item.year),
    name: text(item.name),
    address: item.address === undefined ? null : cardAddress(item.address),
    title: item.title === undefined ? null : text(item.title),
    ext: item.ext === undefined ? null : map(item.ext),
  };
}

/** A card's labels as the core gave them, member by member: nothing else a map might hold reaches the caller. */
function cardLabels(value: TapeValue | undefined): CardLabels {
  const labels = map(value);
  const brand = text(labels.brand);
  if (labels.kind !== "card" || !cardBrands.has(brand)) {
    throw new SyloCryptoError("the core gave a card's labels it doesn't define");
  }
  return {
    item: text(labels.item),
    version: number(labels.version),
    at: number(labels.at),
    brand: brand as CardBrand,
    last4: text(labels.last4),
    month: number(labels.month),
    year: number(labels.year),
    name: text(labels.name),
    title: labels.title === undefined ? null : text(labels.title),
  };
}

/** A login's sign-in method as the core gave it: one it defines, or null where the login says none. */
function signInMethod(value: TapeValue | undefined): SignInMethod | null {
  return value === "social" || value === "email" || value === "passkey" ? value : null;
}

function vaultItem(value: TapeValue | undefined): VaultItem {
  const item = map(value);
  const optional = (member: TapeValue | undefined): string | null => (member === undefined ? null : text(member));
  const common = { item: text(item.item), version: number(item.version), at: number(item.at), ext: item.ext === undefined ? null : map(item.ext) };
  if (item.kind === "login") {
    return {
      kind: "login",
      ...common,
      origins: list(item.origins).map(text),
      password: optional(item.password),
      method: signInMethod(item.method),
      provider: optional(item.provider),
      username: optional(item.username),
      title: optional(item.title),
      note: optional(item.note),
      allow: item.allow === "site" ? "site" : null,
    };
  }
  if (item.kind === "never-fill") {
    return { kind: "never-fill", ...common, host: text(item.host) };
  }
  if (item.kind === "lock") {
    return { kind: "lock", ...common, lock: bytes(item.lock), kid: bytes(item.kid), ls: bytes(item.ls) };
  }
  throw new SyloCryptoError("the core gave a vault item of a kind it doesn't define");
}

/** A seed's labels as the core gave them, member by member. */
function seedLabels(value: TapeValue | undefined): SeedLabels {
  const labels = map(value);
  const optional = (member: TapeValue | undefined): string | null => (member === undefined ? null : text(member));
  if (labels.kind !== "otp") {
    throw new SyloCryptoError("the core gave a seed's labels of another kind");
  }
  return {
    kind: "otp",
    item: text(labels.item),
    version: number(labels.version),
    at: number(labels.at),
    origins: list(labels.origins).map(text),
    digits: number(labels.digits),
    period: number(labels.period),
    allow: labels.allow === "site" ? "site" : null,
    issuer: optional(labels.issuer),
    username: optional(labels.username),
    title: optional(labels.title),
    login: optional(labels.login),
  };
}

const originMatches: ReadonlySet<string> = new Set(["exact", "site", "sibling", "none"]);
const otpHashes: ReadonlySet<string> = new Set(["sha1", "sha256", "sha512"]);

function seedChoices(choices: SeedChoices): TapeMap {
  const optional = (name: "allow" | "title" | "login"): TapeMap => {
    const value = own(choices, name);
    return value === undefined ? {} : { [name]: value };
  };
  const ext = own(choices, "ext");
  const origins = [...required(choices, "origins", "the origins a seed's code may be filled on")];
  return { origins, ...optional("allow"), ...optional("title"), ...optional("login"), ...(ext === undefined ? {} : { ext: { ...ext } }) };
}

/** Labels as the core gave them, member by member: nothing else a map might hold reaches the caller. */
function vaultLabels(value: TapeValue | undefined): VaultLabels {
  const labels = map(value);
  const optional = (member: TapeValue | undefined): string | null => (member === undefined ? null : text(member));
  const common = { item: text(labels.item), version: number(labels.version), at: number(labels.at) };
  if (labels.kind === "login") {
    const origins = list(labels.origins).map(text);
    return {
      kind: "login",
      ...common,
      origins,
      username: optional(labels.username),
      title: optional(labels.title),
      method: signInMethod(labels.method),
      provider: optional(labels.provider),
      hasPassword: labels.has_password === true,
      allow: labels.allow === "site" ? "site" : null,
      fills: labels.fills === "ask" || labels.fills === "own" ? labels.fills : null,
    };
  }
  if (labels.kind === "never-fill") {
    return { kind: "never-fill", ...common, host: text(labels.host), ext: labels.ext === undefined ? null : map(labels.ext) };
  }
  throw new SyloCryptoError("the core gave labels of a kind it doesn't define");
}

const cardBrands: ReadonlySet<string> = new Set(["visa", "mastercard", "amex", "discover", "jcb", "diners", "unionpay", "other"]);

function cardAddress(value: TapeValue | undefined): CardAddress {
  const address = map(value);
  const part = (name: "line2" | "region" | "postal") => (address[name] === undefined ? {} : { [name]: text(address[name]) });
  return { line1: text(address.line1), city: text(address.city), country: text(address.country), ...part("line2"), ...part("region"), ...part("postal") };
}

/** A payment request your Sylo sent a device, as the device approves it and the handler checks it (crypto objects spec, rules 154 and 155;
 * the client protocol's `pay_request`): the request's id and run, the merchant (the registrable domain of `top`'s host), the amount in the
 * currency's minor units, the currency, the merchant's top-level page, the processor's recogniser and its exact host, when the request
 * expires, and where it ships when it does. */
export interface PaymentRequest {
  readonly id: string;
  readonly run: string;
  readonly merchant: string;
  readonly amount: number;
  readonly currency: string;
  readonly top: string;
  readonly recogniser: string;
  readonly host: string;
  readonly expires: number;
  readonly ship?: string;
}

function paymentRequest(request: PaymentRequest): TapeMap {
  const ship = own(request, "ship");
  return {
    id: request.id,
    run: request.run,
    merchant: request.merchant,
    amount: request.amount,
    currency: request.currency,
    top: request.top,
    recogniser: request.recogniser,
    host: request.host,
    expires: request.expires,
    ...(ship === undefined ? {} : { ship }),
  };
}

/** A sign-in request your Sylo sent a device and the paired Chrome saw itself, as the device approves it and the Chrome checks it (crypto
 * objects spec, rules 293 and 294; the client protocol's `signin` request with `field: "sso"`): the request's id and run, the origin of the
 * frame that holds the button, the tab's top-level page, the company's name from the fixed list (`google`, `apple`, `microsoft`, `discord`), the
 * account the person's Vault records for this site and company (its username) when it does, and when the request expires. */
export interface SsoRequest {
  readonly id: string;
  readonly run: string;
  readonly origin: string;
  readonly top: string;
  readonly provider: string;
  readonly user?: string;
  readonly expires: number;
}

function ssoRequest(request: SsoRequest): TapeMap {
  const user = own(request, "user");
  return {
    id: request.id,
    run: request.run,
    origin: request.origin,
    top: request.top,
    provider: request.provider,
    expires: request.expires,
    ...(user === undefined ? {} : { user }),
  };
}

/** A request over HTTPS as the card store reads one (rules 158 to 160): the paused request the box holds, its method, URL, headers (lowercase
 * names, values of visible ASCII) and body. */
export interface PausedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

/** A processor's answer as the core hands it back (rule 160): only the headers the recogniser passes back, and the body with the card's
 * traces replaced by the test card's. */
export interface ProcessorAnswer {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

/** A recogniser (rule 156), as the app's build has it (`@sylo/protocol`'s list): the core checks it again before it sends a card. */
export type CardRecogniser = TapeMap;

/** How sending a card ended once the checks before it passed (rule 161). `sent: false`: nothing reached the processor. `sent: true` with an
 * `answer`: the processor's, rewritten. `sent: true` with `refused`: the card went, but the answer wasn't one to hand back (`bad_answer`), or
 * still held the card (`answer_holds_card`). `sent: true` alone: sending failed once the card may have reached the processor, so the outcome
 * is unknown and it is never sent again. */
export type CardPaid =
  | { readonly sent: false }
  | { readonly sent: true; readonly answer: ProcessorAnswer }
  | { readonly sent: true; readonly refused: string }
  | { readonly sent: true; readonly answer?: undefined; readonly refused?: undefined };

/** A purchase a phone approved, to send the card for (rules 158 and 161): the chain, the action object and the approval its biometric key
 * signed, the code the person typed (held in the instance), the recogniser the app's build has for the approval's, the paused request your
 * Sylo relayed, the card's vault record (its id, the version the backend served, the highest version of it the device met, the envelope),
 * and the device's clock. */
export interface CardPayInput {
  readonly chain: BundleChain;
  readonly action: Uint8Array;
  readonly approval: Uint8Array;
  readonly code: CardCode;
  readonly recogniser: CardRecogniser;
  readonly request: PausedRequest;
  readonly id: string;
  readonly version: number;
  readonly seen: number | null;
  readonly envelope: Uint8Array;
  readonly now: number;
}

function headerPairs(value: TapeValue | undefined): readonly (readonly [string, string])[] {
  return list(value).map((pair) => {
    const [name, header] = list(pair);
    return [text(name), text(header)] as const;
  });
}

function cardPaid(results: TapeMap): CardPaid {
  if (results.sent !== true) {
    return { sent: false };
  }
  if (results.answer !== undefined) {
    const answer = map(results.answer);
    return { sent: true, answer: { status: number(answer.status), headers: headerPairs(answer.headers), body: bytes(answer.body) } };
  }
  return results.refused === undefined ? { sent: true } : { sent: true, refused: text(results.refused) };
}

/** A version of a card's vault record, as `sealCard` takes it (rules 121 and 148): `id` null for a new record. */
export interface CardSealInput {
  readonly chain: BundleChain;
  readonly id: string | null;
  readonly version: number;
  readonly contents: CardContents;
  readonly now: number;
}

/** A card's record the backend served, and the highest version of it the device met (null for none), to open (rule 123). */
export interface CardOpenInput {
  readonly chain: BundleChain;
  readonly id: string;
  readonly version: number;
  readonly seen: number | null;
  readonly envelope: Uint8Array;
}

function sealCardOn(held: Held, family: "dev" | "device", input: CardSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
  const contents = cardContents(required(input, "contents", "a card's members"));
  const args = { chain: chainOf(held, input.chain), kind: "card", id: input.id, version: input.version, contents, now: input.now };
  return result(callOn(held, `${family}.seal_vault_item`, args), (results) => ({ envelope: bytes(results.envelope), id: text(results.id) }));
}

function openCardOn(held: Held, family: "dev" | "device", operation: "open_vault_item" | "open_vault_labels", input: CardOpenInput): Outcome {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = { chain: chainOf(held, input.chain), kind: "card", id: input.id, version: input.version, seen, envelope: input.envelope };
  return callOn(held, `${family}.${operation}`, args);
}

function cardActionOn(
  held: Held,
  family: "dev" | "device",
  input: { readonly chain: BundleChain; readonly request: PaymentRequest; readonly card: string; readonly exp: number },
): Result<{ readonly action: Uint8Array; readonly id: Uint8Array }> {
  const args = { chain: chainOf(held, input.chain), request: paymentRequest(input.request), card: input.card, exp: input.exp };
  return result(callOn(held, `${family}.card_action`, args), (results) => ({ action: bytes(results.action), id: bytes(results.id) }));
}

function ssoActionOn(
  held: Held,
  family: "dev" | "device",
  input: { readonly chain: BundleChain; readonly request: SsoRequest; readonly exp: number },
): Result<{ readonly action: Uint8Array; readonly id: Uint8Array }> {
  const args = { chain: chainOf(held, input.chain), request: ssoRequest(input.request), exp: input.exp };
  return result(callOn(held, `${family}.sso_action`, args), (results) => ({ action: bytes(results.action), id: bytes(results.id) }));
}

function fillContents(contents: FillContents): TapeMap {
  const origins = [...required(contents, "origins", "a fill's origins")];
  const common = { kind: contents.kind, origins, top: required(contents, "top", "a fill's top"), exp: required(contents, "exp", "a fill's exp") };
  if (contents.kind === "login") {
    const username = own(contents, "username");
    const item = own(contents, "item");
    const password = own(contents, "password");
    return {
      ...common,
      ...(password === undefined ? {} : { password }),
      ...(username === undefined ? {} : { username }),
      ...(item === undefined ? {} : { item }),
    };
  }
  if (contents.kind === "code") {
    return { ...common, code: required(contents, "code", "a code") };
  }
  throw new SyloCryptoError("a fill is a login or a code");
}

function openedFill(results: TapeMap): OpenedFill {
  if (results.kind === "code") {
    return { kind: "code", code: text(results.code) };
  }
  if (results.kind === "login") {
    return { kind: "login", username: orNull(results.username, text), password: orNull(results.password, text), item: orNull(results.item, text) };
  }
  throw new SyloCryptoError("the core gave a fill of a kind it doesn't define");
}

function headKind(kind: string): "plain" | "trusted" | "rotation" {
  if (kind === "plain" || kind === "trusted" || kind === "rotation") {
    return kind;
  }
  throw new SyloCryptoError("the core answered with a head kind this package doesn't know");
}

function summary(results: TapeMap): ChainSummary {
  return { account: bytes(results.account), seq: number(results.seq), head: bytes(results.head) };
}

function openedWebOffer(value: TapeValue | undefined): OpenedWebOffer {
  const offer = map(value);
  return { scopes: list(offer.scopes).map(text), be: offer.be === true, bs: offer.bs === true, until: number(offer.until) };
}

function scopeList(value: TapeValue | undefined): readonly ScopeEpoch[] {
  return list(value).map((entry) => ({ scope: text(map(entry).scope), epoch: number(map(entry).epoch) }));
}

function epochEntry(value: TapeValue | undefined): EpochEntry {
  const entry = map(value);
  return { scope: text(entry.scope), epoch: number(entry.epoch), kem: number(entry.kem), pk: bytes(entry.pk), kid: bytes(entry.kid), from: number(entry.from) };
}

function verifiedIntent(results: TapeMap): VerifiedIntent {
  return {
    id: bytes(results.id),
    root: bytes(results.root),
    renews: orNull(results.renews, bytes),
    kind: text(results.kind),
    device: bytes(results.device),
    role: text(results.role),
    scopes: scopeList(results.scopes),
    nbf: number(results.nbf),
    exp: number(results.exp),
    reads: orNull(results.reads, number),
    releases: orNull(results.releases, number),
    aud: orNull(results.aud, bytes),
    routine: orNull(results.routine, text),
    task: orNull(results.task, text),
    browser: orNull(results.browser, bytes),
    label: orNull(results.label, text),
  };
}

/** A pin's members as the caller gave them: the core refuses `seq` without `head`, or `head` without `seq`. */
function pinArguments(pin: Pin): TapeMap {
  return { account: pin.account, seq: own(pin, "seq"), head: own(pin, "head") };
}

/** A chain's heads and the verifier's pin, which every caller gives: a pin, or null for none. */
function chainArguments(input: ChainInput): TapeMap {
  stale(input, "production", "a chain's input has no production member: the instance checks every chain as its own environment's verifier");
  const pinned = required(input, "pinned", "pinned is the verifier's pin, or null when it holds none: every caller says which");
  return { heads: [...input.heads], pinned: pinned === null ? null : pinArguments(pinned) };
}

/** What a device's check of a page of its log takes (backend API spec, rule 72). */
export interface LogCheckInput {
  readonly account: Uint8Array;
  readonly pin?: LogHead;
  readonly kept: readonly LogHead[];
  readonly head?: LogHead;
  readonly entries: readonly ServedEntry[];
  /** The keys whose carried log pins the person set aside on this device (rule 73). */
  readonly dismissed?: readonly Uint8Array[];
}

function logCheckArguments(input: LogCheckInput): TapeMap {
  const entries = input.entries.map((entry) => {
    const signer = own(entry, "pinSigner");
    return {
      seq: entry.seq,
      at: entry.at,
      writer: entry.writer,
      prev: entry.prev,
      envelope: entry.envelope,
      pin: logHeadArguments(own(entry, "pin")),
      pinSigned: own(entry, "pinSigned"),
      pinSigner: signer === undefined ? null : { by: signer.by, current: signer.current },
    };
  });
  const dismissed = own(input, "dismissed");
  return {
    account: input.account,
    pin: logHeadArguments(own(input, "pin")),
    kept: input.kept.map((kept) => ({ seq: kept.seq, hash: kept.hash })),
    head: logHeadArguments(own(input, "head")),
    entries,
    dismissed: dismissed === undefined ? null : [...dismissed],
  };
}

function logFork(value: TapeValue | undefined): LogFork {
  const fork = map(value);
  return {
    seq: number(fork.seq),
    held: bytes(fork.held),
    served: bytes(fork.served),
    pin: orNull(fork.pin, (pin) => {
      const signer = map(pin);
      return { entry: number(signer.entry), by: bytes(signer.by), current: signer.current === true };
    }),
  };
}

function logHead(value: TapeValue | undefined): LogHead {
  return { seq: number(map(value).seq), hash: bytes(map(value).hash) };
}

function logHeadArguments(head: LogHead | undefined): TapeMap | null {
  return head === undefined ? null : { seq: head.seq, hash: head.hash };
}

/** The verifier's cancel records, which every caller gives, an empty list for none: leaving them out would release or accept what a cancel
 * stopped. */
function cancelRecords(input: { readonly cancelled: readonly CancelRecord[] }): TapeMap[] {
  const records = required(input, "cancelled", "cancelled is the verifier's cancel records, or an empty list when it holds none: every caller gives them");
  // Each record's three members, so one naming more than one target still reaches the core, which refuses it.
  const members = (record: CancelRecord): TapeMap => ({
    intent: ownMember(record, "intent"),
    routine: ownMember(record, "routine"),
    task: ownMember(record, "task"),
  });
  return records.map(members);
}

/** A map of names to values the caller gave (a context, a header list), copied name by name. */
function copied<T extends TapeValue>(record: Readonly<Record<string, T>>): TapeMap {
  return Object.fromEntries(Object.entries(record));
}

function scopeEpochs(scopes: readonly ScopeEpoch[]): TapeMap[] {
  return scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch }));
}

function epochPlan(epoch: { readonly scope: string; readonly epoch: number; readonly from: number }): TapeMap {
  return { scope: epoch.scope, epoch: epoch.epoch, from: epoch.from };
}

function logItem(item: LogItem): TapeMap {
  const blob = ownMember(item, "blob");
  const record = item as Extract<LogItem, { readonly kind: string }>;
  if (blob === undefined) {
    return { scope: item.scope, kind: record.kind, id: record.id, version: record.version };
  }
  if (["kind", "id", "version"].some((name) => ownMember(item, name) !== undefined)) {
    throw new SyloCryptoError("a log item names a blob or a record version, not both");
  }
  return { scope: item.scope, blob };
}

function logEvent(entry: LogEvent): TapeMap {
  // Read once: a getter answering differently each time would otherwise pick one shape and name another event.
  const event = entry.event;
  if (event === "release") {
    return { event, receipt: (entry as Extract<LogEvent, { readonly event: "release" }>).receipt };
  }
  const access = entry as Extract<LogEvent, { readonly event: "read" | "write" }>;
  return { event, intent: access.intent, items: access.items.map(logItem) };
}

function checkedOptions(options: InstanceOptions): Settings {
  const environment = own(options, "environment");
  if (environment === undefined || !ENVIRONMENTS.includes(environment)) {
    throw new SyloCryptoError(`no such environment: ${String(environment)}`);
  }
  const maxCallBytes = own(options, "maxCallBytes") ?? DEFAULT_MAX_CALL_BYTES;
  if (!(Number.isSafeInteger(maxCallBytes) && maxCallBytes >= MIN_CALL_BYTES && maxCallBytes <= MAX_CALL_BYTES)) {
    throw new SyloCryptoError(`maxCallBytes is a whole number of bytes, from ${MIN_CALL_BYTES} to 2^32 - 1`);
  }
  const server = own(options, "server");
  if (server !== undefined && !(server instanceof Uint8Array && server.length === 32)) {
    throw new SyloCryptoError("server is the 32-byte key id of the server's identity key, or absent for none");
  }
  const activations = own(options, "activations");
  if (activations !== undefined && activations !== "proven") {
    throw new SyloCryptoError('activations is "proven", or absent');
  }
  return {
    environment,
    maxCallBytes,
    allowTestInputs: own(options, "allowTestInputs") === true,
    server: server === undefined ? null : new Uint8Array(server),
    activations: activations ?? null,
  };
}

/** The most bytes a seal's arguments may take: what leaves room to open its envelope in a call of at most `maxCallBytes`, so an instance
 * opens whatever it seals. Each chunk's tag is counted for the most chunks a plaintext under the cap can have. */
function sealLimit(maxCallBytes: number): number {
  return maxCallBytes - ENVELOPE_HEADER_ROOM - CHUNK_TAG * Math.ceil(maxCallBytes / CHUNK);
}

/** One instance of the crypto core, with its own memory, serving one environment. */
export class SyloCrypto {
  readonly #engine: Engine;
  // How `renew` makes the next one: another instance of the same module, or of the same native binding.
  readonly #make: () => Engine;
  readonly #options: Settings;
  // How every object this instance gives out reaches it. Its owner token tells this instance's handles from another's.
  readonly #link: Link;
  // Why the instance refuses every call, once it does: a call failed inside the module, a call came in while another ran, or it was renewed.
  #broken: Error | undefined;
  #busy: boolean = false;
  // How many times `dropAll` has run: a handle given out before the latest names nothing any more.
  #drops = 0;

  private constructor(engine: Engine, make: () => Engine, options: Settings) {
    this.#engine = engine;
    this.#make = make;
    this.#options = options;
    this.#link = {
      owner: {},
      environment: options.environment,
      callBytes: options.maxCallBytes,
      call: (operation, args) => this.#call(operation, args),
      seal: (operation, args) => this.#seal(operation, args),
      pay: (operation, args) => this.#pay(operation, args),
      importFile: (operation, args, path) => this.#importFile(operation, args, path),
      drops: () => this.#drops,
    };
    // No own member can be added to shadow `environment` or another getter the package's own checks read. Sealed, not frozen: a bundler
    // that lowers private names to own properties (Expo's web preset, Babel's loose mode) needs those properties to stay writable.
    Object.seal(this);
  }

  /** A new instance of `module` for one environment, whose memory holds nothing of any other instance's. It refuses the test build unless
   * `allowTestInputs` says otherwise, and always for production. */
  static instantiate(module: CompiledModule, options: InstanceOptions): SyloCrypto {
    const settings = checkedOptions(options);
    return SyloCrypto.#start(() => wasmEngine(module), settings);
  }

  /** The same surface over a native binding's instance, which `make` makes, for the platforms that run the core natively: the phones, through
   * `crypto/mobile`. Each instance holds its own objects, as a WebAssembly instance does; the options and their refusals are `instantiate`'s. */
  static fromNative(make: () => NativeInstance, options: InstanceOptions): SyloCrypto {
    const settings = checkedOptions(options);
    return SyloCrypto.#start(() => nativeEngine(make()), settings);
  }

  static #start(make: () => Engine, settings: Settings): SyloCrypto {
    const crypto = new SyloCrypto(make(), make, settings);
    const version = crypto.#must("version", {});
    if (version.abi !== ABI) {
      throw new SyloCryptoError(`the module speaks ABI ${String(version.abi)}, not ${ABI}`);
    }
    if (version.testInputs === true && (!settings.allowTestInputs || settings.environment === "production")) {
      throw new SyloCryptoError(
        "this is the test build, with its test-only inputs; only tests and the tools that stand in for a phone take it, and never for production",
      );
    }
    const init: TapeMap = {
      environment: settings.environment,
      ...(settings.server === null ? {} : { server: settings.server }),
      ...(settings.activations === null ? {} : { activations: settings.activations }),
    };
    crypto.#must("instance.init", init);
    return crypto;
  }

  /** Whether this is the test build, with the test-only inputs and the vector dispatcher; only an instance made with `allowTestInputs` is. */
  get testInputs(): boolean {
    return this.#must("version", {}).testInputs === true;
  }

  /**
   * The core's own version (crypto/core `CORE_VERSION`), a whole number from 1 that a device reports with its registration (backend API
   * spec, rule 24); undefined for a module built before it said one.
   */
  get coreVersion(): number | undefined {
    const core = this.#must("version", {}).core;
    return typeof core === "number" && Number.isSafeInteger(core) && core >= 1 ? core : undefined;
  }

  /** The environment this instance serves. */
  get environment(): Environment {
    return this.#options.environment;
  }

  /** The server this instance serves (crypto objects spec, rule 367): a copy of its key id, or undefined for none. */
  get server(): Uint8Array | undefined {
    return this.#options.server === null ? undefined : new Uint8Array(this.#options.server);
  }

  /** The bytes of this instance's linear memory, which it never gives back: for measuring what an instance costs, and when to renew it. A
   * native instance gives its memory back as it goes, and counts 0. */
  get memoryBytes(): number {
    return this.#engine.memoryBytes();
  }

  /** Wipes this instance's whole memory and makes a new one of the same module and options, which starts small again: an instance's memory
   * never shrinks. Every handle of this one stops working, so a holder renews at its idle tail, after `dropAll`. */
  renew(): SyloCrypto {
    if (this.#busy) {
      this.#reentered();
    }
    this.#end(new SyloCryptoError("this instance was renewed"));
    return SyloCrypto.#start(this.#make, this.#options);
  }

  /** Refuses a call into a broken instance, or one that comes while another runs. */
  #enter(): void {
    if (this.#busy) {
      this.#reentered();
    }
    if (this.#broken !== undefined) {
      throw new SyloCryptoError(`this instance can't be used any more: ${this.#broken.message}`, { cause: this.#broken });
    }
  }

  /** Only the randomness import runs while a call does, so this is something calling back in from it. The module's state belongs to the call
   * it interrupted, so nothing more runs: the instance ends once that call returns. */
  #reentered(): never {
    this.#broken ??= new SyloCryptoError("a call came in while another was running");
    throw new SyloCryptoError("a call came in while another was running; the instance ends with that call", { cause: this.#broken });
  }

  /** Marks the instance broken and zeroes all of its memory: every key and every plaintext in it is gone. */
  #end(reason: Error): void {
    this.#broken ??= reason;
    try {
      this.#engine.end();
    } catch {
      // A native binding that can't end is broken past calling: the instance refuses every later call all the same.
    }
  }

  /** Runs a call whose arguments take at most `maxCallBytes`, or at most `atLeast` when that is more: an operation whose input is larger than
   * the rest, by its spec, gives its own bound. */
  #call(operation: string, args: TapeMap, atLeast = 0): Outcome {
    const max = Math.max(this.#options.maxCallBytes, atLeast);
    const named = max === this.#options.maxCallBytes ? "maxCallBytes, " : "";
    return this.#send(operation, args, max, `a call's arguments take more than ${named}${max} bytes`);
  }

  /** Runs a call that seals what its caller gives, within less than `maxCallBytes`: what an instance seals, it can open. */
  #seal(operation: string, args: TapeMap): Outcome {
    const [max, limit] = [this.#options.maxCallBytes, sealLimit(this.#options.maxCallBytes)];
    const why = `a seal's arguments take more than ${limit} bytes, which leaves room to open its envelope in a call of maxCallBytes, ${max}`;
    return this.#send(operation, args, limit, why);
  }

  /** Runs a call whose arguments take at most `limit` bytes, refused with `tooLong` before any of it reaches the instance. An exception from
   * inside the module leaves its state unknown, perhaps mid-way through a key, so the instance zeroes its whole memory and refuses every later
   * call; the holder makes a new instance. */
  #send(operation: string, args: TapeMap, limit: number, tooLong: string): Outcome {
    this.#enter();
    let ran: Ran;
    try {
      ran = withTape([operation, args], Math.max(0, limit), (tape) => this.#run(tape));
    } catch (error) {
      if (error instanceof TapeTooLong) {
        throw new CallTooLong(tooLong, { cause: error });
      }
      throw error;
    }
    const { status, output } = ran;
    if (this.#broken !== undefined) {
      output.fill(0);
      this.#end(this.#broken);
      throw new SyloCryptoError("a call came in while this one was running: the instance wiped its memory and refuses every later call", {
        cause: this.#broken,
      });
    }
    return outcomeOf(status, output);
  }

  /** Sends a card (`device.card_pay`, crypto objects spec, rule 161), its arguments within `maxCallBytes`: off the JavaScript thread where the
   * engine can, the instance's other calls going on meanwhile; elsewhere as any call, which the module refuses. Once the call went in, the
   * outcome comes back whatever the instance did since, and a binding that fails after then counts as a card that may have gone (`sent`),
   * ending the instance as a call failing inside it does. */
  async #pay(operation: string, args: TapeMap): Promise<Outcome> {
    const pay = this.#engine.pay;
    if (pay === undefined) {
      return this.#call(operation, args);
    }
    this.#enter();
    const max = this.#options.maxCallBytes;
    let sending: Promise<Ran>;
    try {
      sending = withTape([operation, args], max, (tape) => {
        if (this.#broken !== undefined) {
          throw new SyloCryptoError(`this instance can't be used any more: ${this.#broken.message}`, { cause: this.#broken });
        }
        return pay(tape);
      });
    } catch (error) {
      if (error instanceof TapeTooLong) {
        throw new CallTooLong(`a call's arguments take more than maxCallBytes, ${max} bytes`, { cause: error });
      }
      throw error;
    }
    let ran: Ran;
    try {
      ran = await sending;
    } catch (error) {
      this.#end(error instanceof Error ? error : new SyloCryptoError("a card's send threw something other than an error"));
      return { ok: true, value: { sent: true } };
    }
    return outcomeOf(ran.status, ran.output);
  }

  /** Imports the export file at `path` (`device.import_logins`, crypto objects spec, rule 194), its arguments within `maxCallBytes`: on a
   * phone's instance, which reads the file itself; elsewhere this throws, and the caller gives the file's bytes instead. */
  #importFile(operation: string, args: TapeMap, path: string): Outcome {
    const importFile = this.#engine.importFile;
    if (importFile === undefined) {
      throw new SyloCryptoError("only a phone's instance reads an export file by its path: give the file's bytes");
    }
    this.#enter();
    const max = this.#options.maxCallBytes;
    let ran: Ran;
    try {
      ran = withTape([operation, args], max, (tape) => this.#run(tape, (each) => importFile(path, each)));
    } catch (error) {
      if (error instanceof TapeTooLong) {
        throw new CallTooLong(`a call's arguments take more than maxCallBytes, ${max} bytes`, { cause: error });
      }
      throw error;
    }
    return outcomeOf(ran.status, ran.output);
  }

  /** Moves one call's tape in and its result out. Every call runs here, and anything thrown while one runs ends the instance. */
  #run(tape: Uint8Array, runner: (tape: Uint8Array) => Ran = (each) => this.#engine.run(each)): Ran {
    // Writing the tape runs a caller's getters, which may have ended this instance (`renew`) after `#enter` let the call in.
    if (this.#broken !== undefined) {
      throw new SyloCryptoError(`this instance can't be used any more: ${this.#broken.message}`, { cause: this.#broken });
    }
    this.#busy = true;
    try {
      return runner(tape);
    } catch (error) {
      this.#end(error instanceof Error ? error : new SyloCryptoError("a call threw something other than an error"));
      throw new SyloCryptoError("a call failed inside the instance: it wiped its memory and refuses every later call", { cause: error });
    } finally {
      this.#busy = false;
    }
  }

  #must(operation: string, args: TapeMap): TapeMap {
    return must(operation, this.#call(operation, args));
  }

  /** Drops every object this instance holds, wiping every key: the idle tail's one call. Handles taken before it no longer work. */
  dropAll(): void {
    this.#must("drop_all", {});
    this.#drops += 1;
  }

  /** A new service key for the edge (backend API spec, rule 14), from the core's randomness. Its secret is given out this once. */
  createServiceKey(): NewServiceKey {
    const results = this.#must("service_key.create", {});
    return { secret: bytes(results.secret), publicKey: bytes(results.public) };
  }

  /** Imports the edge's service key from the Worker's secret, once (backend API spec, rule 13). The caller wipes `secret` after. */
  importServiceKey(secret: Uint8Array): ServiceKey {
    return new ServiceKey(this.#link, number(this.#must("service_key.import", { secret }).handle));
  }

  /** Rule 14's check of an Ed25519 public key (crypto objects spec), for keys a caller loads from its configuration, such as the backend's
   * session-token keys: `invalid_key` unless it is 32 bytes that decode, encode back the same and aren't of small order. */
  checkEd25519PublicKey(key: Uint8Array): Result<Empty> {
    return result(this.#call("ed25519.check_key", { key }), () => ({}));
  }

  /** What the person typed, read into an origin by the one normalisation (crypto objects spec, rule 363): optionally `https://`, a lowercase host
   * (a DNS name, dotted IPv4 or bracketed IPv6 in its serialized form), optionally a port, optionally one `/`; `:443` and the `/` dropped.
   * `invalid_object` for anything else. */
  normaliseOrigin(address: string): Result<{ readonly origin: string }> {
    return result(this.#call("server.normalise", { address }), (results) => ({ origin: text(results.origin) }));
  }

  /** A server's id and fingerprint from its identity key (crypto objects spec, rule 366): twenty symbols of the pairing alphabet in four groups,
   * the same text the server prints at start. `invalid_key` for an identity that isn't a valid Ed25519 key. */
  serverFingerprint(identity: Uint8Array): Result<{ readonly server: Uint8Array; readonly fingerprint: string }> {
    return result(this.#call("server.fingerprint", { identity }), (results) => ({ server: bytes(results.server), fingerprint: text(results.fingerprint) }));
  }

  /** A nonce for one server proof asked over HTTP (crypto objects spec, rule 364), drawn and kept by the core with the address normalised: send
   * `nonce` to `POST <origin>/.well-known/sylo-server` and check the answer with `verifyServerProof`, which spends the challenge. */
  serverChallenge(origin: string): Result<{ readonly challenge: ServerChallenge; readonly nonce: Uint8Array; readonly origin: string }> {
    return result(this.#call("server_proof.challenge", { origin }), (results) => ({
      challenge: new ServerChallenge(this.#link, number(results.handle)),
      nonce: bytes(results.nonce),
      origin: text(results.origin),
    }));
  }

  /** Checks a server's answer to a challenge (crypto objects spec, rule 364), against this instance's server and the nonce and origin the core
   * kept, in the rule's order. `marked` says the instance is marked (rule 369): its devices seal only to proven activations from now on. A
   * refusal carries what the core lets it report (`ServerProofRefusal`). The challenge is spent whatever the outcome. */
  verifyServerProof(input: {
    readonly challenge: ServerChallenge;
    readonly proof: Uint8Array;
  }): ({ readonly ok: true } & VerifiedServerProof & { readonly marked: boolean }) | ServerProofRefusal {
    const args = { challenge: handleOf(input.challenge, this.#link), proof: input.proof };
    try {
      const outcome = this.#call("server_proof.verify", args);
      if (!outcome.ok) {
        return serverProofRefusal(outcome.code, outcome.report);
      }
      const results = map(outcome.value);
      return { ok: true, ...verifiedServerProof(results), marked: results.marked === true };
    } finally {
      holding(input.challenge).dropped = true;
    }
  }

  /** A connection's nonce (crypto objects spec, rule 364), for the `hello` of a connection that speaks `server_proof`, kept by the core until the
   * connection is dropped: every `welcome`'s and `rekey`'s proof of that connection is checked against it. */
  serverConnection(input: {
    readonly origin: string;
    readonly account: Uint8Array;
  }): Result<{ readonly connection: ServerConnection; readonly nonce: Uint8Array }> {
    return result(this.#call("server_proof.connection", { origin: input.origin, account: input.account }), (results) => ({
      connection: new ServerConnection(this.#link, number(results.handle)),
      nonce: bytes(results.nonce),
    }));
  }

  /** A new server key from the core's randomness (crypto objects spec, rule 368): its seed is given out this once, for the server to keep. */
  createServerKey(): NewServerKey {
    const results = this.#must("server_key.create", {});
    return { secret: bytes(results.secret), identity: bytes(results.identity), server: bytes(results.server), fingerprint: text(results.fingerprint) };
  }

  /** Imports a server's key from its seed (crypto objects spec, rule 368). It signs proofs only on an instance whose `server` is its id. The
   * caller wipes `secret` after. */
  importServerKey(secret: Uint8Array): ServerKey {
    return new ServerKey(this.#link, number(this.#must("server_key.import", { secret }).handle));
  }

  /** Checks a service request's signature (backend API spec, rule 15), up to its step 5, which the backend's nonce store makes, as this
   * instance's environment's backend checks one. */
  verifyRequest(request: ReceivedServiceRequest): Result<VerifiedServiceRequest> {
    sameEnvironment(request, this.environment);
    const headers = Object.fromEntries(Object.entries(request.headers).map(([name, values]) => [name, [...values]]));
    const seen = required(request, "seen", "seen is the nonces already accepted, or an empty list for a caller whose own store checks them");
    const args = {
      keys: copied(request.keys),
      now: request.now,
      method: request.method,
      target: request.target,
      headers,
      ...bodyArguments(request),
      seen: [...seen],
    };
    return result(this.#call("service.verify", args), (results) => ({
      key: text(results.key),
      account: text(results.account),
      accountId: bytes(results.accountId),
      intent: orNull(results.intent, text),
      nonce: bytes(results.nonce),
      time: number(results.time),
    }));
  }

  /** The backend's check of a place token a joiner passed on (backend API spec, rule 141), as this instance's environment's backend checks one:
   * `place_refused` for a token of another shape, one no key of the edge's signed (the key-release Worker's included), or one more than two
   * minutes from `now`. Every member of `place` the caller holds goes to the core, so a token with one more is refused, not trimmed. */
  verifyPlace(input: { readonly keys: Readonly<Record<string, NamedServiceKey>>; readonly now: number; readonly place: PlaceToken }): Result<VerifiedPlace> {
    sameEnvironment(input, this.environment);
    const keys = Object.fromEntries(Object.entries(input.keys).map(([name, key]) => [name, { pk: key.pk, caller: key.caller }]));
    const place = Object.fromEntries(Object.keys(input.place).map((name) => [name, ownMember(input.place, name) ?? null]));
    return result(this.#call("place.verify", { keys, now: input.now, place }), (results) => ({
      country: text(results.country),
      region: orNull(results.region, text),
      city: orNull(results.city, text),
    }));
  }

  /** The request digest a request proof or an activation request signs (crypto objects spec, rule 96), in this instance's environment: from
   * the body's bytes, or from their SHA-256 for a body hashed as it streams. */
  requestDigest(request: DigestedRequest): Uint8Array {
    sameEnvironment(request, this.environment);
    const args = { method: request.method, target: request.target, ...bodyArguments(request) };
    return bytes(this.#must("request.digest", args).digest);
  }

  /** A package's file list (rule 286): `files` sorted by hash, the same file named twice once, with the manifest's `files` for it.
   * `invalid_object` for no file, more than 524288, a size out of 1 to 64 MiB or one hash with two sizes. The files go to the core in pages
   * within half the call cap (rule 298), so a list of any number of files is made. */
  packageFileList(files: readonly PackageFile[]): Result<PackageFileList> {
    return makeFileList(this.#link, files);
  }

  /** The `!item` a device puts in the `ext` of the one-turn intent it signs beside a mailbox item (rule 289): `hash`, the SHA-256 of the item's
   * envelope, and `id`, the client message id the item's context names. `invalid_object` for an id that isn't 1 to 256 code points. */
  itemBinding(input: { readonly item: Uint8Array; readonly id: string }): Result<{ readonly binding: TapeMap }> {
    return result(this.#call("mailbox_item.binding", { item: input.item, id: input.id }), (results) => ({ binding: map(results.binding) }));
  }

  /** Reads a package's file list with no key (rule 286), as a store of packages checks one: its entries, or the decoding's code and
   * `invalid_object` for any other shape. The list goes to the core in pieces within half the call cap (rule 298), so a list of any size up
   * to the rule's 32 MiB is read, with the code it gives read whole. */
  readPackageFileList(data: Uint8Array): Result<{ readonly files: readonly PackageFile[] }> {
    const read = readFileList(this.#link, data);
    let outcome: Outcome;
    try {
      outcome = callOn(read.reader, "file_list_read.end", {});
    } finally {
      endSet(read.reader);
    }
    return result(outcome, () => ({ files: read.files }));
  }

  /** Checks a file against its entry in a package's file list (rule 286): `wrong_package` for another length or SHA-256. */
  checkPackageFile(input: { readonly hash: Uint8Array; readonly size: number; readonly bytes: Uint8Array }): Result<Empty> {
    return result(this.#call("package.check_file", { hash: input.hash, size: input.size, bytes: input.bytes }), () => ({}));
  }

  /** Reads a Remote grant as rule 48 says, with no check of who signed it (rule 309): what a relay needs to refuse another account's grant or an old
   * `seq`. Nothing acts on a grant read this way; the host checks it with `BundleChain.verifyRemoteGrant`. */
  decodeRemoteGrant(grant: Uint8Array): Result<DecodedRemoteGrant> {
    return result(this.#call("remote_grant.decode", { grant }), (results) => ({
      id: bytes(results.id),
      account: bytes(results.account),
      bundle: bytes(results.bundle),
      on: results.on === true,
      seq: number(results.seq),
      nbf: number(results.nbf),
      signer: bytes(results.signer),
    }));
  }

  /** Decodes an object as the crypto objects spec's rule 48 says, checking no signature. An envelope's id covers its payload. */
  decodeObject(type: ObjectType, data: Uint8Array): Result<DecodedObject> {
    return result(this.#call("object.decode", { type, bytes: data }), (results) => ({
      object: map(results.object),
      sig: results.sig instanceof Uint8Array ? results.sig : null,
      passkey: results.passkey === null ? null : passkeySignature(results.passkey),
      id: bytes(results.id),
      headerLength: number(results.headerLength),
    }));
  }

  /** An envelope's header from its first bytes and its whole length, refused as `decodeObject("envelope", ...)` refuses the whole envelope
   * (rules 33, 39 and 48), for one too large to pass in a call: `prefix` is its first 4096 bytes, or all of a shorter one. No `id`, which
   * hashes the whole envelope. A prefix shorter than that, or longer than `length`, throws. */
  decodeEnvelopeHeader(prefix: Uint8Array, length: number): Result<{ readonly object: TapeMap; readonly headerLength: number }> {
    return result(this.#call("object.decode_envelope_header", { prefix, length }), (results) => ({
      object: map(results.object),
      headerLength: number(results.headerLength),
    }));
  }

  /** A package part's header as a store of packages checks it with no key (crypto objects spec, rule 282; backend API spec, rule 162):
   * `prefix` is the part's first 4096 bytes, or all of a shorter one, and `length` the whole part's. Refused as rule 48 refuses a header of
   * the type `backup`, then `wrong_context` unless its context is exactly that of `account`'s part `part` of `package`. A prefix of any other
   * length throws. It says nothing of who made the part, which only the signed manifest does. */
  decodePackagePartHeader(input: {
    readonly prefix: Uint8Array;
    readonly length: number;
    readonly account: Uint8Array;
    readonly package: Uint8Array;
    readonly part: number;
  }): Result<{ readonly kid: Uint8Array; readonly headerLength: number }> {
    const { prefix, length, account, part } = input;
    return result(this.#call("object.decode_package_part_header", { prefix, length, account, package: input.package, part }), (results) => ({
      kid: bytes(results.kid),
      headerLength: number(results.headerLength),
    }));
  }

  /** Rule 79's idempotency key of use `n` (1 to 100) of an approval whose action's `idem` is `idem` (16 bytes): `H(T("sylo/v1/use", idem,
   * n))`, so the command handler never hashes it itself. */
  useKey(idem: Uint8Array, n: number): Uint8Array {
    return bytes(this.#must("object.use_key", { idem, n }).key);
  }

  /** Makes an unsigned object (an action object) from its members, `v` and `type` filled in, refused as rule 48 refuses it. */
  encodeObject(type: "action" | "activation-key" | "allowances", members: TapeMap): Result<{ readonly bytes: Uint8Array; readonly id: Uint8Array }> {
    return result(this.#call("object.encode", { type, members }), (results) => ({ bytes: bytes(results.bytes), id: bytes(results.id) }));
  }

  /** `value` as canonical CBOR (crypto objects spec, rules 1 to 9), for a value another spec stores, such as a sealed record's plaintext:
   * `malformed` past the profile's depth. A null anywhere in it throws: the profile has none. */
  encodeCbor(value: TapeValue): Result<{ readonly bytes: Uint8Array }> {
    return result(this.#call("object.cbor_encode", { value }), (results) => ({ bytes: bytes(results.bytes) }));
  }

  /** An app's data sealed under its folder key (crypto objects spec, rule 302), for an envelope whose context is `ctx`: `fk` 32 bytes, `kid` 16,
   * `app` 1 to 64 characters. The seal's `r` is drawn inside the core, so no call can pass one. Refuses with `invalid_object` for a `ctx` rule 35
   * refuses, a `kid` or an `app` of the wrong form; `invalid_key` for an `fk` that isn't 32 bytes; `too_large` for a header past 256 bytes. */
  appSeal(input: {
    readonly fk: Uint8Array;
    readonly app: string;
    readonly kid: Uint8Array;
    readonly ctx: Context;
    readonly plaintext: Uint8Array;
  }): Result<{ readonly sealed: Uint8Array }> {
    const args = { fk: input.fk, app: input.app, kid: input.kid, ctx: copied(input.ctx), plaintext: input.plaintext };
    return result(this.#call("app_seal.seal", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** Opens an app seal (rule 302) as `app`'s, under the folder key `fk` of key id `kid`, for the envelope context `ctx`. The header is checked
   * whole before anything is decrypted: `too_large`, `malformed`, `non_canonical`, `unsupported_version`, `wrong_type`, `invalid_object`; then
   * `wrong_item` for a seal that names another app, `key_mismatch` for another key id, `open_failed` for a chunk that doesn't open. */
  appOpen(input: {
    readonly fk: Uint8Array;
    readonly app: string;
    readonly kid: Uint8Array;
    readonly ctx: Context;
    readonly sealed: Uint8Array;
  }): Result<{ readonly plaintext: Uint8Array }> {
    const args = { fk: input.fk, app: input.app, kid: input.kid, ctx: copied(input.ctx), sealed: input.sealed };
    return result(this.#call("app_seal.open", args), (results) => ({ plaintext: bytes(results.plaintext) }));
  }

  /** A new lock (crypto objects spec, rule 303): its id, key id, and X25519 key pair, drawn inside the core. `ls` is the lock's secret: the
   * device seals it as a `lock` vault item and keeps it only behind its own check; it is never sent anywhere else. */
  lockMake(): Result<{ readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array; readonly lp: Uint8Array }> {
    return result(this.#call("lock.make", {}), (results) => ({
      lock: bytes(results.lock),
      kid: bytes(results.kid),
      ls: bytes(results.ls),
      lp: bytes(results.lp),
    }));
  }

  /** The public key of a lock secret (rule 303): `invalid_key` for an `ls` that isn't 32 bytes. */
  lockPublic(input: { readonly ls: Uint8Array }): Result<{ readonly lp: Uint8Array }> {
    return result(this.#call("lock.public", { ls: input.ls }), (results) => ({ lp: bytes(results.lp) }));
  }

  /** A new item key: 32 random bytes (rule 304). */
  lockItemKey(): Result<{ readonly ik: Uint8Array }> {
    return result(this.#call("lock.item_key", {}), (results) => ({ ik: bytes(results.ik) }));
  }

  /** An item key sealed to the lock's public key (rule 304): 80 bytes, bound to the account, lock, key id and item. */
  lockItemWrap(input: {
    readonly lp: Uint8Array;
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly item: string;
    readonly ik: Uint8Array;
  }): Result<{ readonly wrap: Uint8Array }> {
    const args = { lp: input.lp, account: input.account, lock: input.lock, kid: input.kid, item: input.item, ik: input.ik };
    return result(this.#call("lock.item_wrap", args), (results) => ({ wrap: bytes(results.wrap) }));
  }

  /** Opens an item's wrap with the lock secret (rule 304): `open_failed` for another account, lock, key id or item. */
  lockItemUnwrap(input: {
    readonly ls: Uint8Array;
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly item: string;
    readonly wrap: Uint8Array;
  }): Result<{ readonly ik: Uint8Array }> {
    const args = { ls: input.ls, account: input.account, lock: input.lock, kid: input.kid, item: input.item, wrap: input.wrap };
    return result(this.#call("lock.item_unwrap", args), (results) => ({ ik: bytes(results.ik) }));
  }

  /** A locked item's data sealed under its item key (rule 304), for an envelope whose context is `ctx`. The header's type is `folder-seal`, so
   * an app seal never opens as this or the reverse. `r` is drawn inside the core. */
  lockSeal(input: {
    readonly ik: Uint8Array;
    readonly lock: Uint8Array;
    readonly item: string;
    readonly kid: Uint8Array;
    readonly ctx: Context;
    readonly plaintext: Uint8Array;
  }): Result<{ readonly sealed: Uint8Array }> {
    const args = { ik: input.ik, lock: input.lock, item: input.item, kid: input.kid, ctx: copied(input.ctx), plaintext: input.plaintext };
    return result(this.#call("lock.seal", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** Opens a locked item's seal (rule 304). The header is checked whole first: `too_large`, `malformed`, `non_canonical`,
   * `unsupported_version`, `wrong_type` (an app seal among them), `invalid_object`; then `wrong_item` for another lock or item,
   * `key_mismatch` for another key id, `open_failed` for a chunk that doesn't open. */
  lockOpen(input: {
    readonly ik: Uint8Array;
    readonly lock: Uint8Array;
    readonly item: string;
    readonly kid: Uint8Array;
    readonly ctx: Context;
    readonly sealed: Uint8Array;
  }): Result<{ readonly plaintext: Uint8Array }> {
    const args = { ik: input.ik, lock: input.lock, item: input.item, kid: input.kid, ctx: copied(input.ctx), sealed: input.sealed };
    return result(this.#call("lock.open", args), (results) => ({ plaintext: bytes(results.plaintext) }));
  }

  /** The `items` member of a lock statement (rule 305): `H(T("sylo/v1/lock-items", sorted item ids))`. */
  lockItemsDigest(input: { readonly items: readonly string[] }): Result<{ readonly items: Uint8Array }> {
    return result(this.#call("lock.items_digest", { items: [...input.items] }), (results) => ({ items: bytes(results.items) }));
  }

  /** The members of a `lock-open` statement (rule 305), for a device to sign with `device.prepare` and a presence key. `exp - nbf` is at most
   * 600000 ms. The activation is the id `activation` gives or `proven`'s, which an instance holding a marked device takes in place of an id
   * (crypto objects spec, rule 369). */
  lockOpenMembers(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly device: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly items: readonly string[];
    readonly work: string;
    readonly activation?: Uint8Array;
    readonly proven?: ProvenActivation;
    readonly nbf: number;
    readonly exp: number;
  }): Result<{ readonly members: TapeValue }> {
    const { proven, ...rest } = input;
    const args = { ...rest, items: [...input.items], ...(proven === undefined ? {} : { proven: handleOf(proven, this.#link) }) };
    return result(this.#call("lock.open_members", args), (results) => ({ members: results.members ?? null }));
  }

  /** The members of a `lock-put` statement (rule 305). */
  lockPutMembers(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly device: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly items: readonly string[];
    readonly nbf: number;
    readonly exp: number;
  }): Result<{ readonly members: TapeValue }> {
    const args = { ...input, items: [...input.items] };
    return result(this.#call("lock.put_members", args), (results) => ({ members: results.members ?? null }));
  }

  /** A web device's `lock-open` or `lock-put`, first step (rules 305 and 248): the body for the entry's passkey to sign and the challenge (base64url) its
   * assertion is asked for. `by` is the id of the entry's `passkey` key; `work` and `activation` are an opening's. Finish it with `finishWebLockStatement`. */
  prepareWebLockStatement(input: {
    readonly kind: "open" | "put";
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly device: Uint8Array;
    readonly by: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly items: readonly string[];
    readonly work?: string;
    readonly activation?: Uint8Array;
    readonly nbf: number;
    readonly exp: number;
  }): Result<{ readonly body: Uint8Array; readonly challenge: string }> {
    const args = {
      kind: input.kind,
      account: input.account,
      bundle: input.bundle,
      device: input.device,
      by: input.by,
      lock: input.lock,
      kid: input.kid,
      items: [...input.items],
      work: input.work ?? "",
      activation: own(input, "activation") ?? new Uint8Array(32),
      nbf: input.nbf,
      exp: input.exp,
    };
    return result(this.#call("lock.web_body", args), (results) => ({ body: bytes(results.body), challenge: text(results.challenge) }));
  }

  /** The statement from `prepareWebLockStatement`'s body and the assertion the passkey made over its challenge. It checks no signature: the edge's verify does. */
  finishWebLockStatement(input: {
    readonly kind: "open" | "put";
    readonly body: Uint8Array;
    readonly sig: Uint8Array;
    readonly ad: Uint8Array;
    readonly cd: Uint8Array;
  }): Result<{ readonly statement: Uint8Array }> {
    return result(this.#call("lock.web_finish", { ...input }), (results) => ({ statement: bytes(results.statement) }));
  }

  /** An item key sealed to the activation key of the Durable Object that asked, for one opening (rule 306): `activationPk`, or `proven`'s, which
   * an instance holding a marked device takes in place of a key (crypto objects spec, rule 369). */
  lockReleaseSeal(input: {
    readonly activationPk?: Uint8Array;
    readonly proven?: ProvenActivation;
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly item: string;
    readonly work: string;
    readonly statement: Uint8Array;
    readonly ik: Uint8Array;
  }): Result<{ readonly sealed: Uint8Array }> {
    const { proven, ...rest } = input;
    const args = { ...rest, ...(proven === undefined ? {} : { proven: handleOf(proven, this.#link) }) };
    return result(this.#call("lock.release_seal", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** The members of a `lock-pw` statement (rule 305), which a device signs with its presence key to set, change or remove the password at the
   * key-release Worker. `seq` is the one after the last the Worker took (it says which in every answer); `request` is `H(sealed request)` for a set. */
  lockPwMembers(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly device: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly op: "set" | "remove";
    readonly seq: number;
    readonly generation: number;
    readonly request?: Uint8Array;
    readonly nbf: number;
    readonly exp: number;
  }): Result<{ readonly members: TapeValue }> {
    const args = { ...input, request: own(input, "request") ?? null };
    return result(this.#call("lock.pw_members", args), (results) => ({ members: results.members ?? null }));
  }

  /** A password request (rule 307): `h`, a one-time public key and the time `at` (milliseconds) sealed to the key-release Worker's lock key, and the one-time
   * secret that opens its answer, which the caller keeps for the round trip only. A request is fresh for five minutes and is answered once. */
  lockPasswordRequest(input: {
    readonly workerPk: Uint8Array;
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly h: Uint8Array;
    readonly at: number;
  }): Result<{ readonly sealed: Uint8Array; readonly reply: Uint8Array }> {
    return result(this.#call("lock.password_request", { ...input }), (results) => ({ sealed: bytes(results.sealed), reply: bytes(results.reply) }));
  }

  /** Opens the Worker's answer to a password request (rule 307): `t`; `open_failed` for an answer made for another request, account, lock or key id. */
  lockPasswordAnswerOpen(input: {
    readonly reply: Uint8Array;
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly answer: Uint8Array;
  }): Result<{ readonly t: Uint8Array }> {
    return result(this.#call("lock.password_answer_open", { ...input }), (results) => ({ t: bytes(results.t) }));
  }

  /** A password's salt: 16 random bytes (rule 307). */
  lockPasswordSalt(): Result<{ readonly salt: Uint8Array }> {
    return result(this.#call("lock.password_salt", {}), (results) => ({ salt: bytes(results.salt) }));
  }

  /** `Argon2id(password, salt, m = 64 MiB, t = 3, p = 1)` (rule 307). The password is in Unicode normalization form C, which the caller does
   * (`invalid_object` for fewer than 12 or more than 256 characters, or a salt that isn't 16 bytes). About a second on a phone. */
  lockPasswordHash(input: { readonly password: string; readonly salt: Uint8Array }): Result<{ readonly h: Uint8Array }> {
    return result(this.#call("lock.password_hash", { password: input.password, salt: input.salt }), (results) => ({ h: bytes(results.h) }));
  }

  /** The lock secret wrapped under the password's hash `h` and the key-release Worker's answer `t` (rule 307): 64 bytes. */
  lockPasswordWrap(input: {
    readonly ls: Uint8Array;
    readonly t: Uint8Array;
    readonly h: Uint8Array;
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
  }): Result<{ readonly wrap: Uint8Array }> {
    return result(this.#call("lock.password_wrap", { ...input }), (results) => ({ wrap: bytes(results.wrap) }));
  }

  /** Opens a password wrap (rule 307): `open_failed` for another `t`, `h`, account, lock or key id. */
  lockPasswordUnwrap(input: {
    readonly t: Uint8Array;
    readonly h: Uint8Array;
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly wrap: Uint8Array;
  }): Result<{ readonly ls: Uint8Array }> {
    return result(this.#call("lock.password_unwrap", { ...input }), (results) => ({ ls: bytes(results.ls) }));
  }

  /** One canonical CBOR value of at most `limit` bytes, read as rule 7 says: `too_large`, `malformed` or `non_canonical` otherwise. */
  decodeCbor(data: Uint8Array, limit: number): Result<{ readonly value: TapeValue }> {
    return result(this.#call("object.cbor_decode", { bytes: data, limit }), (results) => ({ value: results.value ?? null }));
  }

  /** Checks a bundle chain from its genesis as this instance's environment's verifier, then against the pin unless it is null (rules 65 and
   * 66). A production instance refuses a chain listing a dev device (rule 63), `dev_device`. */
  verifyBundle(input: ChainInput): Result<ChainSummary> {
    return result(this.#call("bundle.verify", chainArguments(input)), summary);
  }

  /** The head digest of a bundle head (crypto objects spec, rule 332): the hash of its body without its statements and without a rotation's
   * `pop`, which a trust or rotate statement names. The head is decoded as rule 48 says, and no signature is checked. */
  headDigest(head: Uint8Array): Result<{ readonly digest: Uint8Array }> {
    return result(this.#call("bundle.head_digest", { head }), (results) => ({ digest: bytes(results.digest) }));
  }

  /** Checks what the backend serves of a contact (crypto objects spec, rule 350): `first`, its line statement number 0, or null when none
   * was served; `line`, statements in order; `card`, its newest card when one was served; `pin`, the values of a verified contact pin
   * for that contact, or null at first sight; and `firstId`, the id of the contact's statement 0 as the reader got it from an invite link
   * or a join proof (change `verify-person-first`; the people spec's rules 22, 28 and 32), or null for a test pair's reader. With it, a
   * line served that doesn't begin there is `contact_mismatch`, so first sight no longer rests on the backend's word; one not of 32
   * bytes is `invalid_object` before anything else. `first`, `pin` and `firstId` are always given, so no caller is at first sight by a
   * forgotten member. Each statement after the starting one is taken only when a signer in the set of the one before it signed it. Gives where the
   * walk ended and, with a card, its epoch and keys. `contact_mismatch` for another statement 0 or another statement at the pinned
   * number, which nothing mends but the two people linking again; `stale_line`, `line_broken`, `unknown_key`, `bad_signature`,
   * `old_identity`, `rotated_epoch`, `stale_card` and the rest leave the pin as it is; `too_large` for more than 256 statements in `line`.
   * A handoff is followed only with `handoffs` true, which a full device alone passes: the new identity is then its to pin. Any other
   * caller (a person's Sylo, a relay) leaves it out: the walk then ends before the first handoff that passes and the result is
   * `{ moved: true, n, line }`, the statement before the handoff and nothing else: no identity, no floor and no card to read by
   * mistake. The caller sends nothing to the contact until a device has pinned the new identity. With `moved` false the result holds
   * where the walk ended and the card. */
  verifyPerson(input: {
    readonly contact: Uint8Array;
    readonly first: Uint8Array | null;
    readonly line: readonly Uint8Array[];
    readonly card?: Uint8Array;
    readonly pin: Pinned | null;
    readonly firstId: Uint8Array | null;
    readonly handoffs?: boolean;
  }): Result<PersonChecked> {
    const pin = input.pin === null ? null : pinnedArguments(input.pin);
    const args = {
      contact: input.contact,
      first: input.first,
      line: [...input.line],
      card: input.card ?? null,
      pin,
      first_id: input.firstId,
      handoffs: input.handoffs === true,
    };
    return result(this.#call("person.verify", args), (results): PersonChecked => {
      if (results.moved !== false) {
        return { moved: true, n: number(results.n), line: bytes(results.line) };
      }
      const card = orNull(results.card, (given) => ({ epoch: number(map(given).epoch), kid: bytes(map(given).kid), spk: bytes(map(given).spk) }));
      return { moved: false, ...walked(results), card };
    });
  }

  /** Checks a contact's talk card on its line (crypto objects spec, rule 376), for a device about to seal to that contact. `contact`, `first`,
   * `line`, `pin` and `firstId` are `verifyPerson`'s, with its refusals first; a handoff is followed, as a full device alone may. `held` is
   * the talk card the reader holds of this contact, or null when it holds none: always given, since without it an older card would pass.
   * Then `wrong_account`, `invalid_key`, `old_identity`, `bad_signature`; `stale_card` for a card of another number of rotations than the
   * line's last statement says; once the line and the served card have passed, `held_broken` for a held card that doesn't decode or isn't this
   * contact's; `stale_card` for a card older than the held one; and `card_conflict` for the held card's number with other bytes. On any refusal
   * but `held_broken` the reader keeps the card it holds, and on `card_conflict` it seals nothing to the contact until a newer card passes. A
   * native instance alone. */
  verifyTalkCard(input: {
    readonly contact: Uint8Array;
    readonly first: Uint8Array | null;
    readonly line: readonly Uint8Array[];
    readonly pin: Pinned | null;
    readonly firstId: Uint8Array | null;
    readonly held: Uint8Array | null;
    readonly card: Uint8Array;
  }): Result<TalkCard> {
    const args = {
      contact: input.contact,
      first: input.first,
      line: [...input.line],
      pin: input.pin === null ? null : pinnedArguments(input.pin),
      first_id: input.firstId,
      held: input.held,
      card: input.card,
    };
    return result(this.#call("talk_card.verify", args), talkCard);
  }

  /** The name of the direct chat of two accounts (crypto objects spec, rule 377), the same whichever is given first. `wrong_account` for one
   * account twice. */
  directChat(a: Uint8Array, b: Uint8Array): Result<{ readonly chat: string }> {
    return result(this.#call("chat.direct", { a, b }), (results) => ({ chat: text(results.chat) }));
  }

  /** The running hash of a chat after its message `seq` (crypto objects spec, rule 377): `before` is the one after the message before it, 32
   * zero bytes for the first, and `hash` the SHA-256 of the message's envelope. */
  chatRun(input: { readonly chat: string; readonly before: Uint8Array; readonly seq: number; readonly hash: Uint8Array }): Result<{
    readonly run: Uint8Array;
  }> {
    const args = { chat: input.chat, before: input.before, seq: input.seq, hash: input.hash };
    return result(this.#call("chat.run", args), (results) => ({ run: bytes(results.run) }));
  }

  /** Checks entries of a chat's log (crypto objects spec, rule 381): all of them from the first, or the ones after `from`, the log an earlier
   * check gave, or null for none. `first` has every line the caller knows of the two accounts, each account's in the order they were its own, the
   * one it has now last; none where it knows none, on purpose. A run of entries whose line goes on is given whole. The entry's own codes;
   * `wrong_chat`; `entry_broken` for a number, a `prev`, a run or an order of statements that doesn't follow; the line's codes; `bad_signature`
   * for a card its account's identity didn't sign; `stale_card` for one that isn't newer than the account's last here; `unknown_key` for a signer
   * whose card isn't their newest here, and `bad_signature`. Then, for an account the caller knows a line of: `contact_mismatch` where the log's
   * isn't the last one known, or has another statement at a number the caller knows, and `stale_line` where it ends before the statement held and
   * `line` doesn't lead there. It gives the log so far; a refusal leaves the caller with the one it had.
   *
   * When the caller's pin or its own line moves, it calls this again with the log it kept, no entries and what it knows now: `contact_mismatch`
   * then says that the log left the true line, and `chatCardGood` for which messages. It says so too of a log that hasn't got the account's new line
   * yet, so that line is left out of `first` until the log has it (the chats spec, rule 23). While the log has entries of one account alone, that it
   * is one of the chat's two is the caller's to check. */
  verifyChatEntries(input: {
    readonly chat: string;
    readonly entries: readonly Uint8Array[];
    readonly from: ChatLog | null;
    readonly first: readonly KnownLine[];
  }): Result<{ readonly log: ChatLog }> {
    const from = required(input, "from", "the log an earlier check gave, or null for a check from the first entry");
    const args = {
      chat: input.chat,
      entries: [...input.entries],
      from: from === null ? null : chatLogArguments(from),
      first: input.first.map(knownLineArguments),
    };
    return result(this.#call("chat.verify_entries", args), (results) => ({ log: chatLog(results.log) }));
  }

  /** Checks entries of a group's log (crypto objects spec, rule 385): `verifyChatEntries` for a chat whose name is a `g.` one, with member entries
   * among the card entries. The log begins with its maker's card and `make`, and each member entry is checked against who is in at the entry
   * before it. `first` has the lines the caller knows: its own, and its contacts' by their pins; whom it knows no line of is held to the first id
   * their newest invite names. Beside `verifyChatEntries`'s codes: `wrong_chat` for a direct chat's name, and for a card entry about someone
   * neither in the group nor invited; `entry_broken` for a log that doesn't begin so, and for an invite whose card doesn't follow it;
   * `not_allowed` for an entry its signer may not sign there; `group_full` for an invite past 20; and `contact_mismatch` for an invite whose
   * first id isn't one of the caller's lines of that person, and for card entries after an invite on another line. The log it gives says who is
   * in, as `group`. */
  verifyGroupLog(input: {
    readonly chat: string;
    readonly entries: readonly Uint8Array[];
    readonly from: ChatLog | null;
    readonly first: readonly KnownLine[];
  }): Result<{ readonly log: ChatLog }> {
    const from = required(input, "from", "the log an earlier check gave, or null for a check from the first entry");
    const args = {
      chat: input.chat,
      entries: [...input.entries],
      from: from === null ? null : chatLogArguments(from),
      first: input.first.map(knownLineArguments),
    };
    return result(this.#call("chat.verify_group_log", args), (results) => ({ log: chatLog(results.log) }));
  }

  /** Whether a message was signed while the card it names was its sender's (crypto objects spec, rule 381). `message` is its place in the chat, and
   * `after` has the SHA-256 of each envelope from the message after it to the furthest cut of the cards that came later, those of lines nobody
   * vouched for left out; where none came later none are read. `first` has every line the caller knows today, a new one that the log hasn't got yet
   * among them. `unknown_key` for a card that isn't in the log; `stale_line` as in `verifyChatEntries`; and `card_void` for a message past any of
   * those cuts, for one that a cut's running hash doesn't hold, or under a card the caller can't bear out: one of a line nobody vouched for, one past
   * where the log left the line the caller knows, or, on a line that ended, past its `held`. A native instance alone. */
  chatCardGood(input: {
    readonly log: ChatLog;
    readonly first: readonly KnownLine[];
    readonly card: TalkCardName;
    readonly message: ChatRunPlace;
    readonly after: readonly Uint8Array[];
  }): Result<Empty> {
    const { account, rotations, n } = input.card;
    const [log, first] = [chatLogArguments(input.log), input.first.map(knownLineArguments)];
    const args = { log, first, account, rotations, n, ...runPlaceArguments(input.message), after: [...input.after] };
    return result(this.#call("chat.card_good", args), () => ({}));
  }

  /** Checks a chat's key set as whoever keeps it does, with no key (crypto objects spec, rule 378): the set's codes; `wrong_chat` for another
   * chat or epoch; the codes of `card`, the talk card of its maker from the chat's log; `unknown_key` for a set that names another; and
   * `bad_signature`. What its boxes hold only the people they are for can check. */
  checkChatKeySet(input: { readonly chat: string; readonly epoch: number; readonly set: Uint8Array; readonly card: Uint8Array }): Result<{
    readonly set: ChatKeySet;
  }> {
    const args = { chat: input.chat, epoch: input.epoch, set: input.set, card: input.card };
    return result(this.#call("chat.check_key_set", args), (results) => ({ set: chatKeySet(results.set) }));
  }

  /** Checks a chat's signed message with no key, for a report (crypto objects spec, rule 379): the codes of `card`, the talk card it names, then
   * its own; `wrong_account` for a card that isn't its sender's; `unknown_key` for one of another number; and `bad_signature`. Anyone can make
   * up a card: given `identity`, an identity key of the sender's line, `cardSigned` says whether that key signed it, and it is null without. */
  checkChatMessage(input: { readonly message: Uint8Array; readonly card: Uint8Array; readonly identity: Uint8Array | null }): Result<{
    readonly message: ChatMessage;
    readonly cardSigned: boolean | null;
  }> {
    const identity = required(input, "identity", "an identity key of the sender's line, or null when the caller has none");
    return result(this.#call("chat.check_message", { message: input.message, card: input.card, identity }), (results) => ({
      message: chatMessage(results.message),
      cardSigned: orNull(results.signed, (signed) => signed === true),
    }));
  }

  /** Checks a removal of one of `sender`'s messages in `chat` (crypto objects spec, rule 380), and gives the message's id: the removal's codes;
   * `wrong_chat`; `wrong_account` for another sender; the codes of `card`, the sender's talk card; `unknown_key` and `bad_signature`. The chat's
   * object gives the sender's newest card in its log. */
  verifyChatRemoval(input: { readonly removal: Uint8Array; readonly chat: string; readonly sender: Uint8Array; readonly card: Uint8Array }): Result<{
    readonly id: Uint8Array;
  }> {
    const args = { removal: input.removal, chat: input.chat, sender: input.sender, card: input.card };
    return result(this.#call("chat.verify_removal", args), (results) => ({ id: bytes(results.id) }));
  }

  /** Checks a signed peer item against one card with no key (crypto objects spec, rule 359): `item` is the signed item as its receiver
   * opened it or its sender made it, and `card` a card the caller verified itself when it stored it. Nothing of the card's own signature
   * or its place on a line is checked here, and none of what a receiver checks at opening (rule 353): no floor, no grace, no `exp`. A
   * pass says only that the key the card names signed these members and the item's body. Rule 48's codes for the card, then for the
   * item; `wrong_account` for a card that isn't the account's the item is `from`; `unknown_key` for an item of an epoch above the card's
   * and `stale_sender_key` for one below it; then `bad_signature`. It gives what the signature covers but the body, which the caller
   * reads from the item itself (`decodeObject`) once this passed. */
  checkPeerItem(input: { readonly item: Uint8Array; readonly card: Uint8Array }): Result<{
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly id: Uint8Array;
    readonly kind: string;
    readonly at: number;
    readonly exp: number;
    readonly epoch: number;
  }> {
    return result(this.#call("peer_item.check", { item: input.item, card: input.card }), (results) => ({
      from: bytes(results.from),
      to: bytes(results.to),
      id: bytes(results.id),
      kind: text(results.kind),
      at: number(results.at),
      exp: number(results.exp),
      epoch: number(results.epoch),
    }));
  }

  /** A text as the writer of an item with words first makes it (people spec, rule 64): each carriage return and line feed together, carriage
   * return alone, U+2028 and U+2029 one line feed, a tab a space, and the whole in Normalization Form C. Nothing else changes, and nothing is
   * refused here: `writeItemBody` refuses what still breaks the rule. */
  itemText(typed: string): string {
    return text(this.#must("peer_item.text", { text: typed }).text);
  }

  /** The body of an item with words (people spec, rule 64, `write_item_body`), for `sealPeerItem`. A text goes in as it will be sent, so give
   * it through `itemText` first. The first that applies: `unknown_item_kind`; `too_large` for a body over 60000 bytes; `malformed_item_body`
   * for members not as the rule says, a text it refuses among them. */
  writeItemBody(item: ItemBody): Result<{ readonly body: Uint8Array }> {
    return result(this.#call("peer_item.write_body", { kind: item.kind, members: { ...item.members } }), (results) => ({ body: bytes(results.body) }));
  }

  /** What an opened item's `body` says (people spec, rule 64, `read_item_body`), by the item's `kind`: `unknown_item_kind`, then
   * `malformed_item_body` for a body that isn't exactly what `writeItemBody` makes. */
  readItemBody(input: { readonly kind: string; readonly body: Uint8Array }): Result<ItemBody> {
    // The core answers only for the four kinds, each with its own members.
    return result(this.#call("peer_item.read_body", input), (results) => ({ kind: input.kind, members: map(results.members) }) as unknown as ItemBody);
  }

  /** The members of an account's first line statement (crypto objects spec, rule 357), but `v`, `type` and `key`: the chain as it stands
   * after its last head. A trusted signer signs them: a `biometric` key through `PlatformDevice.prepare` and `finish` with the type
   * `"peer-line"`, or `signLineStatement`. `replaces` is statement 0 of the line this one starts over, when the account has one, taken
   * from a line this device has just checked with `BundleChain.verifyOwnLine`: the statement is then timed after it, whatever this
   * device's clock says, so the backend takes it (`wrong_account` and `line_broken` for one that is no statement 0 of this account). A native instance, or the module's test
   * build (where a dev account, with no trusted signer, signs its first statement for the tools that stand in for a phone); the release module
   * leaves it out with the other calls that make a line, since only a full device makes a statement. */
  firstLineMembers(input: { readonly chain: BundleChain; readonly at: number; readonly replaces?: Uint8Array }): Result<{ readonly members: TapeMap }> {
    const args = { chain: handleOf(input.chain, this.#link), at: input.at, replaces: input.replaces ?? null };
    return result(this.#call("line.first_members", args), (results) => ({ members: map(results.members) }));
  }

  /** A line statement of the members given, signed in the core (rule 357): by the recovery signing key of `words`, or, on a chain with no
   * trusted signer, by the identity key of `identity`, a device of this instance. Exactly one of the two. `key_mismatch` for members that
   * name another key. A native instance, or the module's test build; the release module leaves it out. */
  signLineStatement(input: { readonly members: TapeMap; readonly words?: string; readonly identity?: DevDevice | PlatformDevice }): Result<{
    readonly statement: Uint8Array;
  }> {
    const identity = input.identity === undefined ? null : handleOf(input.identity, this.#link);
    const args = { members: input.members, words: input.words ?? null, identity };
    return result(this.#call("line.sign", args), (results) => ({ statement: bytes(results.statement) }));
  }

  /** Gives a head `PlatformDevice.signHeadOnLine` or `signChangeHeadOnLine` held back, with its line statement (rule 357): `statement`,
   * the one the act asked for, signed by the act's `signer`, or `words`, whose recovery signing key signs it here. Exactly one of the two:
   * it throws for both or neither, and the act is dropped all the same. The head and the statement go to the backend in one request. The act
   * is used once, whatever the core answers: a refused one is begun again. `line_mismatch` for another statement, `unknown_key` for a
   * statement or words that aren't the act's signer's, `bad_signature`. A native instance alone. */
  finishLineAct(input: { readonly act: LineAct; readonly statement?: Uint8Array; readonly words?: string }): Result<{
    readonly head: Uint8Array;
    readonly statement: Uint8Array;
  }> {
    // The act is used once whatever is passed, another instance's included: a call that never reaches the core drops it where it is
    // held, so no held head outlives it.
    let act: ReturnType<typeof handleOf>;
    try {
      if ((input.words === undefined) === (input.statement === undefined)) {
        throw new SyloCryptoError("a line act is finished with its statement or with the recovery words, exactly one of the two");
      }
      act = handleOf(input.act, this.#link);
    } catch (error) {
      input.act.drop();
      throw error;
    }
    try {
      const outcome =
        input.words === undefined
          ? this.#call("line.act_finish", { act, statement: input.statement })
          : this.#call("line.act_words", { act, words: input.words });
      return result(outcome, (results) => ({ head: bytes(results.head), statement: bytes(results.statement) }));
    } finally {
      holding(input.act).dropped = true;
    }
  }

  /** The head digest of a head a device is about to sign, from its members (rule 332): they name their `signers` already, and each signer's
   * statement then names this digest. A native instance alone, as `recoveryKey` and `recoveryStatement` are: the WebAssembly module leaves
   * the three calls out, since only a full device signs a head. */
  membersDigest(members: TapeMap): Result<{ readonly digest: Uint8Array }> {
    return result(this.#call("bundle.members_digest", { members }), (results) => ({ digest: bytes(results.digest) }));
  }

  /** The recovery signing key the words give, its public half and key id (rule 330): what a head commits as `recovery`, and what typed words
   * are compared with. Rule 30's codes for words that aren't recovery words. */
  recoveryKey(words: string): Result<{ readonly pk: Uint8Array; readonly kid: Uint8Array }> {
    return result(this.#call("bundle.recovery_key", { words }), (results) => ({ pk: bytes(results.pk), kid: bytes(results.kid) }));
  }

  /** A trust statement, or with `rotate` a rotate statement, by the words' recovery signing key on the head whose digest is given (rules 330
   * and 332). */
  recoveryStatement(input: { readonly words: string; readonly digest: Uint8Array; readonly at: number; readonly rotate?: boolean }): Result<{
    readonly statement: Uint8Array;
  }> {
    const args = { words: input.words, digest: input.digest, at: input.at, rotate: input.rotate === true };
    return result(this.#call("bundle.recovery_statement", args), (results) => ({ statement: bytes(results.statement) }));
  }

  /** Checks a bundle chain as `verifyBundle` does and keeps it, to extend head by head and to check proofs and intents against. A chain whose
   * heads take more than a call's bytes opens with its first heads and is extended with the rest. */
  openChain(input: ChainInput): Result<ChainSummary & { readonly chain: BundleChain }> {
    const outcome = this.#call("chain.open", chainArguments(input));
    return result(outcome, (results) => ({ ...summary(results), chain: new BundleChain(this.#link, number(results.handle)) }));
  }

  /** Makes the activation the Durable Object runs as until it sleeps (rules 43 and 102): its keys, and the keys released to it, stay here. */
  createActivation(): Activation {
    const results = this.#must("activation.create", {});
    return new Activation(this.#link, number(results.handle), bytes(results.keyObject), bytes(results.id));
  }

  /** A pairing this side makes and shows the code of (crypto objects spec, rule 105), in this instance's environment: its id and the code's
   * secret (5 symbols, for the code the pairing code spec writes), made in the core, and this side's share to send with it. */
  createPairing(input: { readonly kind: PairingKind; readonly me: "joiner" | "approver"; readonly exp: number }): {
    readonly pairing: Pairing;
    readonly id: Uint8Array;
    readonly secret: string;
    readonly share: Uint8Array;
  } {
    const results = this.#must("pairing.create", { kind: input.kind, initiator: input.me, exp: input.exp });
    return { pairing: new Pairing(this.#link, number(results.handle)), id: bytes(results.pairing), secret: text(results.secret), share: bytes(results.share) };
  }

  /** The other side of a pairing, which typed or scanned its code: the terms the backend relays, and the code's secret, 5 symbols. */
  joinPairing(input: PairingTerms & { readonly secret: string }): { readonly pairing: Pairing; readonly share: Uint8Array } {
    const args = { kind: input.kind, initiator: input.initiator, exp: input.exp, pairing: input.pairing, secret: input.secret };
    const results = this.#must("pairing.join", args);
    return { pairing: new Pairing(this.#link, number(results.handle)), share: bytes(results.share) };
  }

  /** A browser's companion proof, first step (rule 117): the body the core makes and the message the browser's WebCrypto key signs. */
  prepareCompanion(input: {
    readonly account: Uint8Array;
    readonly grant: Uint8Array;
    readonly browser: Uint8Array;
    readonly aud: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<Prepared> {
    const args = { account: input.account, grant: input.grant, browser: input.browser, aud: input.aud, challenge: input.challenge };
    return result(this.#call("companion.prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** The companion proof from its body and WebCrypto's ECDSA signature over the message (r and s, 32 bytes each, any s): s made low, then
   * checked under the session key. `bad_signature` for another key's signature, `unknown_key` for a body naming another key. */
  finishCompanion(input: { readonly body: Uint8Array; readonly browser: Uint8Array; readonly signature: Uint8Array }): Result<{ readonly proof: Uint8Array }> {
    const args = { body: input.body, browser: input.browser, signature: input.signature };
    return result(this.#call("companion.finish", args), (results) => ({ proof: bytes(results.proof) }));
  }

  /** A browser's home channel proof, first step (crypto objects spec, rules 273 and 285): the body the core makes under the grant, over the
   * channel's hash and the head the browser pinned, and the message its WebCrypto session key signs. */
  prepareChannelProof(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly hash: Uint8Array;
    readonly grant: Uint8Array;
    readonly browser: Uint8Array;
  }): Result<Prepared> {
    const args = { account: input.account, bundle: input.bundle, hash: input.hash, grant: input.grant, browser: input.browser };
    return result(this.#call("channel_proof.prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** The browser's channel proof from its body and WebCrypto's ECDSA signature over the message (r and s, 32 bytes each, any s), as
   * `finishCompanion` makes a companion proof. `bad_signature` for another key's signature, `unknown_key` for a body naming another key. */
  finishChannelProof(input: {
    readonly body: Uint8Array;
    readonly browser: Uint8Array;
    readonly signature: Uint8Array;
  }): Result<{ readonly proof: Uint8Array }> {
    const args = { body: input.body, browser: input.browser, signature: input.signature };
    return result(this.#call("channel_proof.finish", args), (results) => ({ proof: bytes(results.proof) }));
  }

  /** An extension's hands proof, first step (rule 201): the body the core makes and the message the extension's WebCrypto key signs. */
  prepareHands(input: {
    readonly account: Uint8Array;
    readonly grant: Uint8Array;
    readonly browser: Uint8Array;
    readonly aud: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<Prepared> {
    const args = { account: input.account, grant: input.grant, browser: input.browser, aud: input.aud, challenge: input.challenge };
    return result(this.#call("hands.prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** An extension's signed fill key, last step (rule 205): the signed object from the body `FillKey.prepareHostKey` made and WebCrypto's ECDSA
   * signature over its message (r and s, 32 bytes each, any s), as `finishHands` makes a hands proof. `bad_signature` for another key's
   * signature, `unknown_key` for a body naming another key. */
  finishHostFillKey(input: {
    readonly body: Uint8Array;
    readonly browser: Uint8Array;
    readonly signature: Uint8Array;
  }): Result<{ readonly signed: Uint8Array }> {
    const args = { body: input.body, browser: input.browser, signature: input.signature };
    return result(this.#call("host_fill_key.finish", args), (results) => ({ signed: bytes(results.signed) }));
  }

  /** The hands proof from its body and WebCrypto's ECDSA signature over the message, as `finishCompanion` makes a companion proof. */
  finishHands(input: { readonly body: Uint8Array; readonly browser: Uint8Array; readonly signature: Uint8Array }): Result<{ readonly proof: Uint8Array }> {
    const args = { body: input.body, browser: input.browser, signature: input.signature };
    return result(this.#call("hands.finish", args), (results) => ({ proof: bytes(results.proof) }));
  }

  /** The browser box filler's one-time key for one browser task (`run`) in one start of the box (`start`, 22 characters of base64url)
   * (crypto objects spec, rule 125): its secret made in the core and kept there, behind the `FillKey`. `invalid_object` for a run that
   * isn't id text or a start that isn't 22 characters of base64url. */
  createFillKey(input: { readonly run: string; readonly start: string }): Result<{ readonly fillKey: FillKey }> {
    return result(this.#call("fill.create_key", { run: input.run, start: input.start }), (results) => ({
      fillKey: new FillKey(this.#link, number(results.handle), {
        key: bytes(results.key),
        id: bytes(results.id),
        kid: bytes(results.kid),
        run: text(results.run),
        start: text(results.start),
      }),
    }));
  }

  /** A full device's view, first step (crypto objects spec, rule 207): a one-time key made in the core and kept there behind the `SealedView`, and
   * its public half `pk`, and the key id `browser` of the extension's session key (`browser`, 65 bytes, as the person's pairing named it, which the
   * view keeps and checks the reply against). They go into the offer the device signs with a biometric presence key as a `"view-offer"` (`account`,
   * `view`, `run`, `browser`, `pk`, `at`, `exp` at most two minutes after, as any device-signed object is). Then `offered` with the signed offer. */
  beginView(input: { readonly browser: Uint8Array }): Result<{ readonly sealedView: SealedView; readonly pk: Uint8Array; readonly browser: Uint8Array }> {
    return result(this.#call("view.begin", { browser: input.browser }), (results) => ({
      sealedView: new SealedView(this.#link, number(results.handle)),
      pk: bytes(results.pk),
      browser: bytes(results.browser),
    }));
  }

  /** The extension's side of a view (rule 208): the offer checked against the head it pinned at pairing (`head`, `account`) and the view
   * and run the edge named, a one-time key made and kept, and the reply's body with the message the extension's session key `browser` signs.
   * Refuses with the offer's codes: `wrong_account`, `unknown_key`, `wrong_key_role`, `bad_signature`, `wrong_context`, `wrong_run`,
   * `not_yet_valid`, `expired`, `replayed_request` for an offer this instance accepted before. Finish with `finishReply`.
   *
   * From crypto objects 1.40 an offer may name a web grant (`grant` in the offer, rule 287): a browser's session key signed it. `grant` is then the
   * signed web intent the edge passed (without it such an offer is `unknown_key`), and the codes of rule 287 apply, in its order: `wrong_audience`
   * (not a web grant, or one that doesn't say `view`), `wrong_account`, `unknown_key`, `wrong_key_role`, `bad_signature`, `not_yet_valid`,
   * `expired`, `wrong_intent`. The result's `delegation` then says what the view rests on; the caller ends the view at `until` and when the newest
   * head it verifies no longer lists `signer`. An offer with no `grant` member is checked as ever, and a `grant` passed beside it is not read. */
  acceptView(input: {
    readonly offer: Uint8Array;
    readonly head: Uint8Array;
    /** Left out, the account is the one the head itself names (the head's own `account` member, or its id for the first head). */
    readonly account?: Uint8Array;
    readonly view: string;
    /** Left out where the checking side is not told the run (the extension is told the view alone). */
    readonly run?: string;
    readonly browser: Uint8Array;
    readonly now: number;
    /** The signed web intent the edge passed in `view_open`, for an offer a web session key signed (rule 287). */
    readonly grant?: Uint8Array;
  }): Result<{
    readonly sealedView: SealedView;
    readonly offer: Uint8Array;
    readonly body: Uint8Array;
    readonly message: Uint8Array;
    /** What a view opened under a web grant rests on; none for a view a device's key opened. */
    readonly delegation?: { readonly grant: Uint8Array; readonly signer: Uint8Array; readonly until: number };
  }> {
    const args = {
      offer: input.offer,
      head: input.head,
      ...(input.account === undefined ? {} : { account: input.account }),
      view: input.view,
      ...(input.run === undefined ? {} : { run: input.run }),
      browser: input.browser,
      now: input.now,
      ...(input.grant === undefined ? {} : { grant: input.grant }),
    };
    return result(this.#call("view.accept", args), (results) => ({
      sealedView: new SealedView(this.#link, number(results.handle)),
      offer: bytes(results.offer),
      body: bytes(results.body),
      message: bytes(results.message),
      ...(results.grant === undefined ? {} : { delegation: { grant: bytes(results.grant), signer: bytes(results.signer), until: number(results.until) } }),
    }));
  }

  /** The members of a voice consent (crypto objects spec, rule 164) for a full device to sign with its background key at the person's yes: the
   * recording and the passage named by their SHA-256, made here, with a random nonce. Sign them as `"voice-consent"` with `sign` or
   * `prepare`. `invalid_object` for times past 2^53 - 1; the signing refuses `ms` outside 10000 to 60000. */
  consentMembers(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly take: Uint8Array;
    readonly ms: number;
    readonly passage: string;
    readonly at: number;
  }): Result<{ readonly members: TapeMap }> {
    const args = { account: input.account, bundle: input.bundle, take: input.take, ms: input.ms, passage: input.passage, at: input.at };
    return result(this.#call("consent.members", args), (results) => ({ members: map(results.members) }));
  }

  /** The members of a Transcendence envelope (rule 167) for a full device to sign with a presence key, never its background key: each cap
   * the person didn't choose at its default (3 calls a day of 10 minutes, neither own voice nor sharing), `exp` at most 90 days after `nbf`,
   * and a random nonce. Sign them as `"transcendence"`; the signing refuses a cap out of range or a longer life (`invalid_object`). */
  envelopeMembers(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly nbf: number;
    readonly exp: number;
    readonly call?: Partial<CallCaps>;
  }): Result<{ readonly members: TapeMap }> {
    const chosen = own(input, "call") ?? {};
    const args = {
      account: input.account,
      bundle: input.bundle,
      nbf: input.nbf,
      exp: input.exp,
      perDay: chosen.perDay ?? null,
      minutes: chosen.minutes ?? null,
      own: chosen.own ?? null,
      share: chosen.share ?? null,
    };
    return result(this.#call("transcendence.members", args), (results) => ({ members: map(results.members) }));
  }

  /** Opens a recording part of the call `call` (rule 170), sealed to the scope epoch whose public key is `pk` (a `conversation` epoch's,
   * from the chain): its key and id made and held in the instance, and the header to store before any segment. Refuses `unknown_kem`,
   * `invalid_object` for a call that isn't id text, and `invalid_key`. Drop the part when the call's stream stops; a stream started again
   * opens a new part. */
  beginRecordingPart(input: { readonly kem: number; readonly pk: Uint8Array; readonly call: string }): Result<{
    readonly recordingPart: RecordingPart;
    readonly part: Uint8Array;
    readonly header: Uint8Array;
  }> {
    return result(this.#call("recording.begin", { kem: input.kem, pk: input.pk, call: input.call }), (results) => ({
      recordingPart: new RecordingPart(this.#link, number(results.handle), bytes(results.part)),
      part: bytes(results.part),
      header: bytes(results.header),
    }));
  }

  /** Starts a backup of the box's home folder (rules 231 and 232), sealed to the `workspace` epoch whose public key is `pk` (from the chain):
   * its content key and id made and held in the instance, and the header, which goes first. Sealing needs no secret, so the box seals with no
   * device online. Refuses `unknown_kem` and `invalid_key`. Seal the archive's stretches in order with `seal`, end it with `finish`. */
  beginBackup(input: { readonly kem: number; readonly pk: Uint8Array }): Result<{
    readonly backupSealer: BackupSealer;
    readonly backup: Uint8Array;
    readonly header: Uint8Array;
  }> {
    return result(this.#call("backup.begin", { kem: input.kem, pk: input.pk }), (results) => ({
      backupSealer: new BackupSealer(this.#link, number(results.handle), bytes(results.backup)),
      backup: bytes(results.backup),
      header: bytes(results.header),
    }));
  }

  /** Starts a home channel as the initiator (crypto objects spec, rule 272), to the activation a verified ticket vouches for: its account,
   * the ticket's id and its channel key. The channel's static and ephemeral keys are made here, for this channel alone; message 1 goes
   * through the relay, and `HomeInitiator.finish` takes message 2. */
  initiateHomeChannel(input: { readonly account: Uint8Array; readonly ticket: Uint8Array; readonly key: Uint8Array }): Result<{
    readonly initiator: HomeInitiator;
    readonly message: Uint8Array;
  }> {
    return result(this.#call("home_channel.initiate", { account: input.account, ticket: input.ticket, key: input.key }), (results) => ({
      initiator: new HomeInitiator(this.#link, number(results.handle)),
      message: bytes(results.message),
    }));
  }

  /** The box's one-time key for one restore (rule 234): its secret made in the core and kept there, behind the `RestoreKey`, whose public half
   * the person's Sylo wraps a backup's key to (`Activation.rewrapBackup`). Drop it once the restore ends. */
  createRestoreKey(): RestoreKey {
    const made = this.#must("restore_key.create", {});
    return new RestoreKey(this.#link, number(made.handle), { kem: number(made.kem), pk: bytes(made.pk), kid: bytes(made.kid) });
  }

  /** A device's check of the fill key a sign-in request carries (rule 125, the client protocol's rule 592): decoded as a fill key, then its
   * run the request's (`wrong_run`). No key is involved. */
  checkFillKey(input: { readonly key: Uint8Array; readonly run: string }): Result<CheckedFillKey> {
    return result(this.#call("fill.check_key", { key: input.key, run: input.run }), (results) => ({
      id: bytes(results.id),
      kid: bytes(results.kid),
      run: text(results.run),
      start: text(results.start),
    }));
  }

  /** A device's seal of one login or code (rule 126), for the fill `fill` (16 bytes) of a sign-in request, to its fill key, which must be for
   * the run `run`: the fill padded to 1024-byte steps and sealed to the filler's key, which the device holds no secret of. `now` is the
   * device's clock, which the fill's `exp` must be after by at most 10 minutes (`invalid_object`). */
  sealFill(input: {
    readonly key: Uint8Array;
    readonly run: string;
    readonly fill: Uint8Array;
    readonly contents: FillContents;
    readonly now: number;
  }): Result<{ readonly sealed: Uint8Array }> {
    const args = { key: input.key, run: input.run, fill: input.fill, contents: fillContents(input.contents), now: input.now };
    return result(this.#call("fill.seal", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** A Hub head checked as the hub spec's rule 6 lists (`verify_head`): decoded as a signed `hub-head` (crypto objects spec, rule 48), then
   * `wrong_env`, `unknown_key`, `bad_signature`, `invalid_object`, `rolled_back`, `not_yet_valid`, `expired`. `keys` are the build's pinned
   * Hub keys (at most two), each with its generation; `accepted` is the highest head the reader took before, `{ generation, seq }`, `{0, 0}`
   * for none, and `held` the bytes of that head: the same head again changes nothing, another with the same generation and `seq` is
   * `rolled_back`. No key is involved. */
  verifyHead(input: {
    readonly head: Uint8Array;
    readonly keys: readonly { readonly kid: Uint8Array; readonly pk: Uint8Array; readonly generation: number }[];
    readonly env: "production" | "staging";
    readonly accepted: { readonly generation: number; readonly seq: number };
    readonly held?: Uint8Array;
    readonly now: number;
  }): Result<HubHead> {
    const args = {
      head: input.head,
      keys: input.keys.map((key) => ({ kid: key.kid, pk: key.pk, generation: key.generation })),
      env: input.env,
      generation: input.accepted.generation,
      seq: input.accepted.seq,
      held: input.held ?? null,
      now: input.now,
    };
    return result(this.#call("hub.verify_head", args), (results) => ({
      generation: number(results.generation),
      seq: number(results.seq),
      index: bytes(results.index),
      issued: number(results.issued),
      expires: number(results.expires),
    }));
  }

  /** A Hub index read as the hub spec's rules 9 and 16 say (`check_index`): `unsupported_version` and `invalid_index` refuse it whole;
   * otherwise the ids of the entries read, in order, and each entry skipped with its code. No key is involved. */
  checkHubIndex(text_: string): Result<{ readonly entries: readonly string[]; readonly skipped: readonly { readonly id: string; readonly code: string }[] }> {
    return result(this.#call("hub.check_index", { text: text_ }, HUB_INDEX_CALL_BYTES), (results) => ({
      entries: list(results.entries).map(text),
      skipped: list(results.skipped).map((each) => {
        const member = map(each);
        return { id: text(member.id), code: text(member.code) };
      }),
    }));
  }

  /** One Hub entry, given as its JSON text, checked by the hub spec's rules 10 to 13 (`check_entry`) and, with `body`, its body by its kind's
   * rule: `invalid_entry`, then `withdrawn` when its `body` hash is among `withdrawn`. No key is involved. */
  checkHubEntry(input: {
    readonly entry: string;
    readonly body?: string;
    readonly withdrawn?: readonly string[];
  }): Result<{ readonly id: string; readonly kind: string }> {
    const args = { entry: input.entry, body: input.body ?? null, withdrawn: [...(input.withdrawn ?? [])] };
    return result(this.#call("hub.check_entry", args), (results) => ({ id: text(results.id), kind: text(results.kind) }));
  }

  /** An invite's keys bound to its inviter (people spec, rules 25 to 27, `invite_keys`): from the invite's `secret` (32 bytes), the
   * `inviter`'s account id (32) and the `invite`'s id (16), the `lookupKey` a redeemer sends the backend and its `lookup`, the hash the
   * inviter posts. A link whose inviter was edited derives keys that match nothing. `malformed_invite` for a part of the wrong size. The MAC
   * key stays in the core: `joinProof` and `checkJoinProof` use it there. */
  inviteKeys(input: { readonly secret: Uint8Array; readonly inviter: Uint8Array; readonly invite: Uint8Array }): Result<{
    readonly lookupKey: Uint8Array;
    readonly lookup: Uint8Array;
  }> {
    const args = { secret: input.secret, inviter: input.inviter, invite: input.invite };
    return result(this.#call("invite.keys", args), (results) => ({ lookupKey: bytes(results.lookupKey), lookup: bytes(results.lookup) }));
  }

  /** The contact key of an invite (people spec, rule 54, `contact_key`): `HKDF(secret, T("sylo/v1/contact-key", inviter, id))`, 32 bytes,
   * which every card between the two people linked through the invite is sealed under, the invite card included. Both sides derive it from
   * the link's secret and keep it in their own sealed `contact` record (rule 59); the backend never holds it. `malformed_invite` for a part
   * of the wrong size. */
  contactKey(input: { readonly secret: Uint8Array; readonly inviter: Uint8Array; readonly invite: Uint8Array }): Result<{ readonly key: Uint8Array }> {
    const args = { secret: input.secret, inviter: input.inviter, invite: input.invite };
    return result(this.#call("invite.contact_key", args), (results) => ({ key: bytes(results.key) }));
  }

  /** The join proof a redeemer gives the inviter from 1.6 (people spec, rule 28, `accept_proof`): the HMAC under the invite's MAC key of
   * the inviter, the invite's id, the `redeemer`'s account id and its own `first` id (32 bytes each), 32 bytes. Binding `first` lets the
   * inviter check the redeemer's line against an id no server chose. `malformed_invite` for a part of the wrong size. */
  acceptProof(input: {
    readonly secret: Uint8Array;
    readonly inviter: Uint8Array;
    readonly invite: Uint8Array;
    readonly redeemer: Uint8Array;
    readonly first: Uint8Array;
  }): Result<{ readonly proof: Uint8Array }> {
    const args = { secret: input.secret, inviter: input.inviter, invite: input.invite, redeemer: input.redeemer, first: input.first };
    return result(this.#call("invite.accept_proof", args), (results) => ({ proof: bytes(results.proof) }));
  }

  /** The inviter's check of a join proof from 1.6 (people spec, rule 29, `check_accept_proof`): made again from the `secret` it kept, its
   * own account id as `inviter`, the invite's id, and the `redeemer` and `first` id the redemption names, and compared in constant time.
   * Only once it passes does the inviter take that account and first id, which the backend handed it. `malformed_invite` for a part of the
   * wrong size, before the proof is looked at; then `bad_join_proof` for a proof that isn't 32 bytes or doesn't verify. */
  checkAcceptProof(input: {
    readonly secret: Uint8Array;
    readonly inviter: Uint8Array;
    readonly invite: Uint8Array;
    readonly redeemer: Uint8Array;
    readonly first: Uint8Array;
    readonly proof: Uint8Array;
  }): Result<{ readonly valid: true }> {
    const { secret, inviter, invite, redeemer, first, proof } = input;
    return result(this.#call("invite.check_accept_proof", { secret, inviter, invite, redeemer, first, proof }), (results) => {
      if (results.valid !== true) {
        throw new SyloCryptoError("the core gave a check that isn't `valid: true`");
      }
      return { valid: true as const };
    });
  }

  /** Seals a contact card (people spec, rules 55 and 56, `seal_contact_card`) under the pair's contact `key` for the `invite` whose key it
   * is: a box of at most 1024 bytes, with a fresh 32-byte `n` the core draws for this box alone, bound to the card's `from`, `to`, the
   * invite and `rev`. An invite card has `to` 32 zero bytes and `rev` 0; a contact card names its reader and a `rev` from 1. `rev` travels
   * beside the box, not in it. `malformed_card` for a card not of rule 55's shape (a name not in NFC or holding a control, direction or
   * invisible character, or starting or ending with a space; a creature that isn't a name; a birthday that isn't a day; a `rev` past
   * 2^32 - 1), or a key or id of the wrong size. A phone's native instance alone (rule 51): the WebAssembly module has no such call. */
  sealContactCard(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly card: ContactCard }): Result<{ readonly box: Uint8Array }> {
    const { card } = input;
    const given = { ...card, birthday: card.birthday ?? null };
    return result(this.#call("contact_card.seal", { key: input.key, invite: input.invite, card: given }), (results) => ({ box: bytes(results.box) }));
  }

  /** Opens a box (people spec, rule 56, `open_contact_card`) under the contact `key`, as the card `from` wrote for `to` under `invite` at
   * `rev`, as the backend's answer gave it: `to` 32 zero bytes and `rev` 0 for an invite card. `malformed_card` for a key or id of the wrong
   * size, a box over 1024 bytes or not of its shape, or what it opens to not a card of rule 55; `bad_contact_card` for a box that doesn't
   * open with what it was given, or whose card names another `from`, `to` or `rev`. The caller keeps, for each writer and contact key, the
   * highest `rev` it opened, and a card at or below it changes nothing. A phone's native instance alone (rule 51): the WebAssembly module has
   * no such call. */
  openContactCard(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Result<{ readonly card: ContactCard }> {
    const { key, box, from, to, invite, rev } = input;
    return result(this.#call("contact_card.open", { key, box, from, to, invite, rev }), (results) => {
      const card = map(results.card);
      const birthday = orNull(card.birthday, text);
      return {
        card: {
          from: bytes(card.from),
          to: bytes(card.to),
          rev: number(card.rev),
          name: text(card.name),
          creature: text(card.creature),
          ...(birthday === null ? {} : { birthday }),
          at: number(card.at),
        },
      };
    });
  }

  /** Makes a picture of at most 1048576 bytes clean (people spec, rule 61, `clean_photo`): the same baseline JPEG with its tables, frame and one
   * scan alone, no application or comment segment and nothing after its end. Nothing is decoded. The clean bytes may be more than the 16384
   * a photo holds: the caller lowers the quality and asks again. `malformed_photo` for a picture rule 61 doesn't take. A phone's native
   * instance alone, as every photo call: the WebAssembly module has none. */
  cleanPhoto(input: { readonly picture: Uint8Array }): Result<{ readonly jpeg: Uint8Array }> {
    return result(this.#call("contact_photo.clean", { picture: input.picture }), (results) => ({ jpeg: bytes(results.jpeg) }));
  }

  /** Seals a contact photo (people spec, rules 61 and 62, `seal_contact_photo`) under the pair's contact `key` for the `invite` whose key it
   * is, as `sealContactCard` seals a card and with tags of its own: a box of at most 16896 bytes. `malformed_photo` for a `jpeg` that isn't
   * clean or is over 16384 bytes, a `rev` outside 1 to 2^32 - 1, a `to` of 32 zero bytes, or a key or id of the wrong size. */
  sealContactPhoto(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly photo: ContactPhoto }): Result<{ readonly box: Uint8Array }> {
    const { photo } = input;
    const given = { ...photo, jpeg: photo.jpeg ?? null };
    return result(this.#call("contact_photo.seal", { key: input.key, invite: input.invite, photo: given }), (results) => ({ box: bytes(results.box) }));
  }

  /** Opens a photo box (people spec, rule 62, `open_contact_photo`) under the contact `key`, as the photo `from` wrote for `to` under
   * `invite` at `rev`. `malformed_photo` for a key, an id or a `rev` of the wrong size, a box over 16896 bytes or not of its shape, or what
   * it opens to not a photo of rule 61, its picture made clean included; `bad_contact_photo` for a box that doesn't open with what it was
   * given, or whose photo names another `from`, `to` or `rev`. The caller keeps the highest `rev` it opened (rule 63). */
  openContactPhoto(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Result<{ readonly photo: ContactPhoto }> {
    const { key, box, from, to, invite, rev } = input;
    return result(this.#call("contact_photo.open", { key, box, from, to, invite, rev }), (results) => {
      const photo = map(results.photo);
      const jpeg = orNull(photo.jpeg, bytes);
      return { photo: { from: bytes(photo.from), to: bytes(photo.to), rev: number(photo.rev), ...(jpeg === null ? {} : { jpeg }), at: number(photo.at) } };
    });
  }

  /** An account's safety code (people spec, rule 33, `safety_code`): `H(T("sylo/v1/safety-code", account, identity))` of the 32-byte
   * `account` id and `identity` key, and its `text`, six groups of five digits joined by one space, which two people compare in person or on
   * a call. It changes at every rotation. `malformed_input` for an input of another size. */
  safetyCode(input: { readonly account: Uint8Array; readonly identity: Uint8Array }): Result<{ readonly code: Uint8Array; readonly text: string }> {
    return result(this.#call("person.safety_code", { account: input.account, identity: input.identity }), (results) => ({
      code: bytes(results.code),
      text: text(results.text),
    }));
  }

  /** The join proof of 1.0 (people spec, rule 28, `join_proof`; kept for its vectors alone, and no device of 1.6 makes or takes it): the
   * HMAC under the invite's MAC key of the inviter, the invite's id and the `redeemer`'s account id (32 bytes), 32 bytes.
   * `malformed_invite` for a part of the wrong size. */
  joinProof(input: {
    readonly secret: Uint8Array;
    readonly inviter: Uint8Array;
    readonly invite: Uint8Array;
    readonly redeemer: Uint8Array;
  }): Result<{ readonly proof: Uint8Array }> {
    const args = { secret: input.secret, inviter: input.inviter, invite: input.invite, redeemer: input.redeemer };
    return result(this.#call("invite.join_proof", args), (results) => ({ proof: bytes(results.proof) }));
  }

  /** The inviter's check of a 1.0 join proof (people spec, rule 29, `check_join_proof`; kept for its vectors alone): made again from the `secret` it kept, its own account
   * id as `inviter`, the invite's id and the `redeemer` the redemption names, and compared in constant time. `malformed_invite` for a part
   * of the wrong size, before the proof is looked at; then `bad_join_proof` for a proof that isn't 32 bytes or doesn't verify. */
  checkJoinProof(input: {
    readonly secret: Uint8Array;
    readonly inviter: Uint8Array;
    readonly invite: Uint8Array;
    readonly redeemer: Uint8Array;
    readonly proof: Uint8Array;
  }): Result<{ readonly valid: true }> {
    const args = { secret: input.secret, inviter: input.inviter, invite: input.invite, redeemer: input.redeemer, proof: input.proof };
    return result(this.#call("invite.check_join_proof", args), (results) => {
      if (results.valid !== true) {
        throw new SyloCryptoError("the core gave a check that isn't `valid: true`");
      }
      return { valid: true as const };
    });
  }

  /** A host's registrable domain (crypto objects spec, rule 180), by the public suffix list this build pins, its ICANN and private sections
   * together: `invalid_object` for text that isn't a host (rule 124), `public_suffix` for a host that is its own public suffix. No key is
   * involved. */
  registrableDomain(host: string): Result<{ readonly domain: string }> {
    return result(this.#call("site.registrable_domain", { host }), (results) => ({ domain: text(results.domain) }));
  }

  /** What a login's or seed's `origins` and `allow` take in of `origin` (rule 181): `invalid_object` for origins that aren't 1 to 16 in
   * order, an allowance other than `site` or an origin that isn't one. No key is involved. */
  loginMatch(input: { readonly origins: readonly string[]; readonly allow: "site" | null; readonly origin: string }): Result<{ readonly match: OriginMatch }> {
    const args = { origins: [...input.origins], allow: input.allow, origin: input.origin };
    return result(this.#call("site.login_match", args), (results) => {
      const found = text(results.match);
      if (!originMatches.has(found)) {
        throw new SyloCryptoError("the core gave a match this version doesn't define");
      }
      return { match: found as OriginMatch };
    });
  }

  /** What a key URI (`otpauth://totp/...`) or a typed key says of a seed (rule 175), its secret read and dropped in the core: `invalid_otp`,
   * `unsupported_otp` (`hotp` among them). */
  readKeyUri(input: { readonly text: string }): Result<KeyUriLabels> {
    return result(this.#call("otp.read_uri", { text: input.text }), (results) => {
      const algorithm = text(results.algorithm);
      if (!otpHashes.has(algorithm)) {
        throw new SyloCryptoError("the core gave a hash this version doesn't define");
      }
      const optional = (member: TapeValue | undefined): string | null => (member === null || member === undefined ? null : text(member));
      return {
        algorithm: algorithm as KeyUriLabels["algorithm"],
        digits: number(results.digits),
        period: number(results.period),
        issuer: optional(results.issuer),
        username: optional(results.username),
      };
    });
  }

  /** Seals one trace to the team's public key `key` (crypto objects spec, rules 145 and 146), as a Sylo's Durable Object does while Debug mode
   * is on: unauthenticated, with the account and the trace's id (1 to 128 characters of letters, digits, `-` and `_`) in its context, which
   * holds no secret. `invalid_object` for an account or id that isn't, `too_large` for a plaintext over 1 MiB, `invalid_key` for a public
   * key that can't be sealed to. */
  sealTrace(input: {
    readonly key: Uint8Array;
    readonly account: string;
    readonly id: string;
    readonly plaintext: Uint8Array;
  }): Result<{ readonly envelope: Uint8Array }> {
    const args = { key: input.key, account: input.account, id: input.id, plaintext: input.plaintext };
    return result(this.#seal("trace.seal", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** A new trace key for the team (rule 144): its secret made in the core and kept there, behind the `TraceKey`; `export` gives the file to
   * keep. */
  createTraceKey(): TraceKey {
    return traceKeyOf(this.#link, this.#must("trace.create_key", {}));
  }

  /** The trace key a file `TraceKey.export` wrote holds. `malformed` for anything else. */
  importTraceKey(file: Uint8Array): Result<{ readonly traceKey: TraceKey }> {
    return result(this.#call("trace.import_key", { file }), (results) => ({ traceKey: traceKeyOf(this.#link, results) }));
  }

  /** The salt a web device's key page evaluates its passkey's PRF over for `purpose` (crypto objects spec, rule 252): `unlock` for everything
   * but the `vault` scope's secrets, `vault` for those. It holds no secret. */
  webPrfSalt(purpose: WebRestPurpose): Uint8Array {
    return bytes(this.#must("web_rest.prf_salt", { purpose }).salt);
  }

  /** The key a web device's secrets of `purpose` are sealed under at rest (rule 252), from the 32-byte output of its passkey's PRF over
   * `webPrfSalt(purpose)` and the device's 16-byte id, held in the instance behind the `RestKey`. The key page drops it, and wipes the PRF
   * output it was given, when it locks. `invalid_key` for a PRF output that isn't 32 bytes, `malformed` for an id that isn't 16. */
  restKey(input: { readonly prf: Uint8Array; readonly id: Uint8Array; readonly purpose: WebRestPurpose }): Result<{ readonly restKey: RestKey }> {
    const args = { prf: input.prf, id: input.id, purpose: input.purpose };
    return result(this.#call("web_rest.key", args), (results) => ({ restKey: new RestKey(this.#link, number(results.handle)) }));
  }

  /** A web device's unlock statement, first step (crypto objects spec, rule 295): the body for the entry's passkey to sign, and the challenge
   * (base64url) its assertion is asked for. `by` is the id of the entry's `passkey` key and `key` the 65-byte ES256 public key of the unlock
   * key the key page made for this unlock. `invalid_key` for an unlock key that isn't a valid ES256 key. */
  prepareWebUnlock(input: {
    readonly account: Uint8Array;
    readonly device: Uint8Array;
    readonly by: Uint8Array;
    readonly key: Uint8Array;
    readonly at: number;
  }): Result<{ readonly body: Uint8Array; readonly challenge: string }> {
    const args = { account: input.account, device: input.device, by: input.by, key: input.key, at: input.at };
    return result(this.#call("web_unlock.body", args), (results) => ({ body: bytes(results.body), challenge: text(results.challenge) }));
  }

  /** The unlock statement from its body and the assertion the passkey made over its challenge: the signature (r and s, 32 bytes each, any s,
   * made low), `authenticatorData` and `clientDataJSON`. It checks no signature: only the edge's `verifyWebUnlock` does, against the chain. */
  finishWebUnlock(input: {
    readonly body: Uint8Array;
    readonly sig: Uint8Array;
    readonly ad: Uint8Array;
    readonly cd: Uint8Array;
  }): Result<{ readonly statement: Uint8Array }> {
    const args = { body: input.body, sig: input.sig, ad: input.ad, cd: input.cd };
    return result(this.#call("web_unlock.finish", args), (results) => ({ statement: bytes(results.statement) }));
  }

  /** A web device's resume proof, first step (rule 296): the body the core makes over the statement's id (`unlock`), the id of the activation
   * key object `welcome` carried (`aud`) and that connection's challenge, and the message the unlock key's WebCrypto signs. */
  prepareWebResume(input: {
    readonly account: Uint8Array;
    readonly unlock: Uint8Array;
    readonly aud: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<Prepared> {
    const args = { account: input.account, unlock: input.unlock, aud: input.aud, challenge: input.challenge };
    return result(this.#call("web_unlock.resume_prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** The resume proof from its body and WebCrypto's ECDSA signature over the message (r and s, 32 bytes each, any s): s made low, then
   * checked under the unlock key. `bad_signature` for another key's signature. */
  finishWebResume(input: { readonly body: Uint8Array; readonly key: Uint8Array; readonly signature: Uint8Array }): Result<{ readonly resume: Uint8Array }> {
    const args = { body: input.body, key: input.key, signature: input.signature };
    return result(this.#call("web_unlock.resume_finish", args), (results) => ({ resume: bytes(results.resume) }));
  }

  /** A web device opened again from what `WebDevice.sealRest` sealed (crypto objects spec, rule 252), in this instance: `id` the entry's 16-byte
   * id, `account` its 32-byte account id, the `unlock` and `vault` keys derived again from the passkey's PRF output (`restKey`), the sealed
   * recipient and each scope epoch's seal. `wrong_device` for a key of another device, `invalid_key` for keys of the wrong purposes, `open_failed`
   * for a seal that doesn't open under its key (a `vault` secret sealed under the `unlock` key, or bytes changed), `wrong_item` for a seal made for
   * another scope or epoch. The device is the one that was sealed; no secret reaches JavaScript. */
  openRest(input: {
    readonly id: Uint8Array;
    readonly account: Uint8Array;
    readonly unlock: RestKey;
    readonly vault: RestKey;
    readonly recipient: Uint8Array;
    readonly scopes: readonly SealedWebScope[];
  }): Result<{ readonly webDevice: WebDevice }> {
    const link = this.#link;
    const args = {
      id: input.id,
      account: input.account,
      unlock: handleOf(input.unlock, link),
      vault: handleOf(input.vault, link),
      recipient: input.recipient,
      scopes: input.scopes.map((held) => ({ scope: held.scope, epoch: held.epoch, sealed: held.sealed })),
    };
    return result(this.#call("web_device.open_rest", args), (results) => ({ webDevice: new WebDevice(link, number(results.handle)) }));
  }

  /** A web device's request proof, first step (crypto objects spec, rule 47): the body and the message its `background` key's WebCrypto signs.
   * `account` and `bundle` (the newest head it verified) are 32 bytes, `by` the `background` key's id, `request` the 32-byte request digest
   * (`requestDigest`) and `at` its clock. The nonce is made in the core. `invalid_object` for a time rule 48 refuses. */
  prepareWebRequestProof(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly by: Uint8Array;
    readonly request: Uint8Array;
    readonly at: number;
  }): Result<Prepared> {
    const args = { account: input.account, bundle: input.bundle, by: input.by, request: input.request, at: input.at };
    return result(this.#call("web_proof.request_prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** A web device's connection proof, first step (rule 51): the body and the message its `background` key's WebCrypto signs, answering the
   * connection whose activation key object is `aud` (32 bytes) with `challenge` (32 bytes). */
  prepareWebConnectionProof(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly by: Uint8Array;
    readonly aud: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<Prepared> {
    const args = { account: input.account, bundle: input.bundle, by: input.by, aud: input.aud, challenge: input.challenge };
    return result(this.#call("web_proof.connection_prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** The proof from its body and WebCrypto's ECDSA signature over the message (`key`, the 65-byte `background` public key; `signature`, r and s,
   * 32 bytes each, any s): s made low, then checked under the key, which the body must name. `unknown_key` for a body naming another key,
   * `bad_signature` for another key's signature, `wrong_type` for a body of the other type. */
  finishWebProof(input: {
    readonly type: "request" | "connection";
    readonly body: Uint8Array;
    readonly key: Uint8Array;
    readonly signature: Uint8Array;
  }): Result<{ readonly proof: Uint8Array }> {
    const args = { type: input.type, body: input.body, key: input.key, signature: input.signature };
    return result(this.#call("web_proof.finish", args), (results) => ({ proof: bytes(results.proof) }));
  }

  /** A web device's own retire statement, first step (rule 258), made with no chain: the body and the message its `background` key's WebCrypto
   * signs. `bundle` is the newest head it verified, `by` the `background` key's id, `device` its own 16-byte id and `at` its clock. The backend
   * takes it through the edge's `edge_cancel`, never `post_cancel`. */
  prepareRetire(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly by: Uint8Array;
    readonly device: Uint8Array;
    readonly at: number;
  }): Result<Prepared> {
    const args = { account: input.account, bundle: input.bundle, by: input.by, device: input.device, at: input.at };
    return result(this.#call("cancel.retire_prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** The retire statement from its body and WebCrypto's ECDSA signature over the message (`key` the 65-byte `background` public key): s made
   * low, then checked under the key, which the body must name. `unknown_key`, `bad_signature` as `finishWebProof`. */
  finishRetire(input: { readonly body: Uint8Array; readonly key: Uint8Array; readonly signature: Uint8Array }): Result<{ readonly cancel: Uint8Array }> {
    const args = { body: input.body, key: input.key, signature: input.signature };
    return result(this.#call("cancel.retire_finish", args), (results) => ({ cancel: bytes(results.cancel) }));
  }

  /** The code the person typed for one purchase from the card store (crypto objects spec, rules 149 and 161), taken into the core once, at
   * their approval, and held there until the one `payWithCard` that sends it, which drops it whatever it returns. The core checks it is 3 or 4
   * digits when it sends, in rule 158's order. */
  holdCardCode(code: string): CardCode {
    return new CardCode(this.#link, number(must("card.code", this.#call("card.code", { code })).handle));
  }

  /** A new dev device, for a new account (rules 31 and 63): software keys a file holds, listed with `dev`, which production refuses. */
  createDevDevice(): DevDevice {
    return new DevDevice(this.#link, number(this.#must("dev.create", {}).handle));
  }

  /** The dev device a file `DevDevice.export` wrote holds. */
  importDevDevice(file: Uint8Array): Result<{ readonly device: DevDevice }> {
    return result(this.#call("dev.import", { file }), (results) => ({ device: new DevDevice(this.#link, number(results.handle)) }));
  }

  /** A new dev device for the account the chain is, recovered with its recovery words and ARK wrap (rule 90): new keys, the account's ARK. */
  recoverDevDevice(input: { readonly chain: BundleChain; readonly words: string; readonly wrap: Uint8Array }): Result<{ readonly device: DevDevice }> {
    const args = { chain: handleOf(input.chain, this.#link), words: input.words, wrap: input.wrap };
    return result(this.#call("dev.recover", args), (results) => ({ device: new DevDevice(this.#link, number(results.handle)) }));
  }

  /** A new platform device for a new account (rule 31): a fresh ARK and device id in the core, and the keys the platform made for it, whose
   * private halves never reach the core, with the marker its entry carries when the platform made them in software (rule 244). `invalid_key`
   * for a key that isn't a valid P-256 public key, `invalid_object` for keys rule 59 refuses or a `soft` device with a biometric key. */
  createDevice(input: { readonly keys: readonly PlatformKey[]; readonly marker?: DeviceMarker }): Result<{ readonly device: PlatformDevice }> {
    const outcome = this.#call("device.create", { keys: platformKeys(input.keys), marker: marker(input) });
    return result(outcome, (results) => ({ device: new PlatformDevice(this.#link, number(results.handle)) }));
  }

  /** A new platform device for the account the chain is, recovered with its recovery words and ARK wrap (rule 90), with the platform's keys. */
  recoverDevice(input: {
    readonly chain: BundleChain;
    readonly words: string;
    readonly wrap: Uint8Array;
    readonly keys: readonly PlatformKey[];
    readonly marker?: DeviceMarker;
  }): Result<{ readonly device: PlatformDevice }> {
    const args = { chain: handleOf(input.chain, this.#link), words: input.words, wrap: input.wrap, keys: platformKeys(input.keys), marker: marker(input) };
    return result(this.#call("device.recover", args), (results) => ({ device: new PlatformDevice(this.#link, number(results.handle)) }));
  }

  /** A new platform device of the account a dev device holds the ARK of, on the same phone: what a phone that kept a dev device's file moves
   * to. The ARK goes from one object to the other inside the core. */
  deviceFromDev(input: { readonly dev: DevDevice; readonly keys: readonly PlatformKey[]; readonly marker?: DeviceMarker }): Result<{
    readonly device: PlatformDevice;
  }> {
    const args = { dev: handleOf(input.dev, this.#link), keys: platformKeys(input.keys), marker: marker(input) };
    return result(this.#call("device.from_dev", args), (results) => ({ device: new PlatformDevice(this.#link, number(results.handle)) }));
  }

  /**
   * A new platform device of the account another platform device holds the ARK of, with the platform's new keys: what a Mac whose device kept
   * software keys moves to once it can make Secure Enclave ones. The ARK goes from one object to the other inside the core; `device` stays
   * open until the caller drops it.
   */
  deviceFromPlatform(input: { readonly device: PlatformDevice; readonly keys: readonly PlatformKey[]; readonly marker?: DeviceMarker }): Result<{
    readonly device: PlatformDevice;
  }> {
    const args = { device: handleOf(input.device, this.#link), keys: platformKeys(input.keys), marker: marker(input) };
    return result(this.#call("device.from_platform", args), (results) => ({ device: new PlatformDevice(this.#link, number(results.handle)) }));
  }

  /** The vault key a sealed vault names: a device checks it is the one its platform holds before it asks the platform anything. */
  vaultKey(vault: Uint8Array): Result<{ readonly vaultPk: Uint8Array }> {
    return result(this.#call("device.vault_key", { vault }), (results) => ({ vaultPk: bytes(results.vaultPk) }));
  }

  /** The first step of opening a vault: the point to ask the platform's vault key about (blinded afresh each time), and the request that
   * opens the vault with its answer. */
  requestVault(vault: Uint8Array): Result<{ readonly request: VaultRequest; readonly point: Uint8Array }> {
    return result(this.#call("device.vault_request", { vault }), (results) => ({
      request: new VaultRequest(this.#link, number(results.handle)),
      point: bytes(results.point),
    }));
  }

  /** Opens a vault with the platform's answer to the request's point (the x-coordinate of its vault key times the point), giving the device it
   * kept. The request is used up, whatever the answer: `open_failed` for an answer that isn't the vault key's. */
  openVault(input: { readonly request: VaultRequest; readonly vault: Uint8Array; readonly shared: Uint8Array }): Result<{ readonly device: PlatformDevice }> {
    const args = { request: handleOf(input.request, this.#link), vault: input.vault, shared: input.shared };
    try {
      return result(this.#call("device.open_vault", args), (results) => ({ device: new PlatformDevice(this.#link, number(results.handle)) }));
    } finally {
      holding(input.request).dropped = true;
    }
  }

  /** The first step of opening a chat's alert where the phone draws it (crypto objects spec, rule 382): the point to ask that code's own key
   * about, and the request that takes its answer. `sealed` is what `Talk.sealAlertKeys` made. For Android's background task: an iPhone's
   * extension has C functions of its own. A phone's native instance alone, as `openAlert` is. */
  requestAlert(sealed: Uint8Array): Result<{ readonly request: AlertRequest; readonly point: Uint8Array }> {
    return result(this.#call("alert.request", { sealed }), (results) => ({
      request: new AlertRequest(this.#link, number(results.handle)),
      point: bytes(results.point),
    }));
  }

  /** Opens an alert with what `requestAlert` asked for, and gives what it says and the name its person knows the sender by. The request is used up,
   * whatever the answer. `open_failed` for an answer that isn't the key's and `invalid_object` for an item of another form; then rule 382's codes
   * for the alert. The phone shows the fixed words for any refusal, and writes nothing it read in an alert to what it keeps of a person. */
  openAlert(input: {
    readonly request: AlertRequest;
    readonly sealed: Uint8Array;
    readonly shared: Uint8Array;
    readonly alert: Uint8Array;
    readonly now: number;
  }): Result<ChatAlert> {
    const { sealed, shared, alert, now } = input;
    try {
      return result(this.#call("alert.open", { request: handleOf(input.request, this.#link), sealed, shared, alert, now }), (results) => ({
        name: results.name === null ? "" : text(results.name),
        ...(results.group === undefined ? {} : { group: { name: text(results.group), own: results.own === true } }),
        words: text(results.words),
        from: bytes(results.from),
        chat: text(results.chat),
        id: bytes(results.id),
        at: number(results.at),
      }));
    } finally {
      holding(input.request).dropped = true;
    }
  }

  /** The key-release Worker's keys of one generation, derived in the core from its 32-byte master secret (key release spec, rule 2), which
   * reaches it this once from the Worker's secret. The caller wipes `master` after. */
  importKeyRelease(master: Uint8Array): KeyRelease {
    return keyReleaseOf(this.#link, this.#must("keyrelease.import", { master }));
  }

  /** A new generation of the key-release Worker's keys, from the core's randomness: its master secret, given out this once for the Worker's
   * secret store, and its keys, whose public halves go into every build's key set (key release spec, rules 2 and 4). */
  createKeyRelease(): { readonly master: Uint8Array; readonly keyRelease: KeyRelease } {
    const results = this.#must("keyrelease.create", {});
    return { master: bytes(results.master), keyRelease: keyReleaseOf(this.#link, results) };
  }

  /** A public key's key id (rule 12): `alg` a signature algorithm's name, such as `ed25519`, or a KEM id. Hashes public data only. */
  keyId(alg: string | number, pk: Uint8Array): Uint8Array {
    return bytes(this.#must("object.key_id", { alg, pk }).kid);
  }

  /** An Unlock Log entry's hash (backend API spec, rule 66). */
  logHash(entry: {
    readonly account: Uint8Array;
    readonly seq: number;
    readonly at: number;
    readonly writer: string;
    readonly prev: Uint8Array | null;
    readonly envelope: Uint8Array;
  }): Uint8Array {
    const args = { account: entry.account, seq: entry.seq, at: entry.at, writer: entry.writer, prev: entry.prev, envelope: entry.envelope };
    return bytes(this.#must("log.hash", args).hash);
  }

  /** A device's check of a served page of its log (backend API spec, rule 72); the new log pin, null while there is none. */
  verifyLog(input: LogCheckInput): Result<{ readonly pin: LogHead | null }> {
    const checked = this.checkLog(input);
    return checked.ok ? checked : { ok: false, code: checked.code };
  }

  /** As `verifyLog`, with what found a fork (backend API spec, rule 73) when the code is `log_fork`. */
  checkLog(input: LogCheckInput): CheckedLog {
    const results = this.#must("log.verify", logCheckArguments(input));
    if (results.refused === undefined) {
      return { ok: true, pin: orNull(results.pin, logHead) };
    }
    return { ok: false, code: text(results.refused), fork: orNull(results.fork, logFork) };
  }

  /** A device's check of a restore hand-off (backend API spec, rule 41): for the request it has pending, signed by a restore key of its build,
   * in this instance's environment. A hand-off of any size is checked: its records and blobs reach the core a few at a time (the core's held
   * records, crypto objects spec, rule 194), each record as its address and its envelope's digest, so no call carries more than half
   * `maxCallBytes` however many records there are. `now` is the device's clock, which the core's bound on how long they are held counts from. */
  verifyHandoff(input: {
    readonly keys: readonly Uint8Array[];
    readonly account: Uint8Array;
    readonly pending: Uint8Array | null;
    readonly handoff: Handoff;
    readonly now: number;
  }): Result<HandedItems> {
    sameEnvironment(input, this.environment);
    const link = this.#link;
    const items: HandedItem[] = [...input.handoff.records.map((record) => ({ record })), ...input.handoff.blobs.map((blob) => ({ blob }))];
    const held = holdInChunks<HandedItem, HeldHandoffCounts>(link, items, handedBytes, (chunk, into) => this.#holdHandoff(input, chunk, into));
    if (!held.ok) {
      return { ok: false, code: held.code };
    }
    // The check consumes the set it names, whatever it says; this drops what is left if the call never reached the core.
    try {
      const args = {
        keys: [...input.keys],
        account: input.account,
        pending: input.pending,
        now: input.now,
        stage: handleOf(held.stage, link),
        handoff: { request: input.handoff.request, sig: input.handoff.sig },
      };
      const outcome = this.#call("handoff.verify", args);
      consumedBy(held.stage);
      return result(outcome, (results) => ({
        records: list(results.records).map((record) => {
          const fields = map(record);
          return { scope: text(fields.scope), kind: text(fields.kind), id: text(fields.id), version: number(fields.version), digest: bytes(fields.digest) };
        }),
        blobs: list(results.blobs).map((blob) => ({ id: text(map(blob).id), scope: text(map(blob).scope), digest: bytes(map(blob).digest) })),
      }));
    } finally {
      endSet(held.stage);
    }
  }

  /** Adds some of a hand-off's records and blobs to the held records `into` names, or to a new set (`handoff.hold`). */
  #holdHandoff(
    input: { readonly account: Uint8Array; readonly now: number },
    chunk: readonly HandedItem[],
    into: HeldHandoff | undefined,
  ): Result<HeldHandoffCounts> {
    const records = chunk.flatMap((item) =>
      "record" in item
        ? [{ scope: item.record.scope, kind: item.record.kind, id: item.record.id, version: item.record.version, envelope: item.record.envelope }]
        : [],
    );
    const blobs = chunk.flatMap((item) => ("blob" in item ? [{ id: item.blob.id, scope: item.blob.scope, digest: item.blob.digest }] : []));
    const args = { account: input.account, now: input.now, records, blobs, ...(into === undefined ? {} : { stage: handleOf(into, this.#link) }) };
    const outcome = this.#call("handoff.hold", args);
    if (!outcome.ok && into !== undefined) {
      consumedBy(into);
    }
    return result(outcome, (results) => ({ stage: into ?? new HeldHandoff(this.#link, number(results.stage)), held: number(results.held) }));
  }

  /** Runs one case of a spec's vectors through the core's own dispatcher. The test build only. */
  runVector(spec: string, operation: string, inputs: TapeMap): Result<{ readonly outputs: TapeMap }> {
    const outcome = this.#call("vectors.run", { spec, operation, inputs });
    return outcome.ok ? { ok: true, outputs: map(outcome.value) } : outcome;
  }
}

/** How a held object reaches the instance that made it. */
interface Link {
  /** The instance's token: one instance's handle is never taken for another's. */
  readonly owner: object;
  readonly environment: Environment;
  /** The most bytes a call's arguments may take (the instance's `maxCallBytes`). */
  readonly callBytes: number;
  readonly call: Caller;
  /** A call that seals what its caller gives, within less than the call cap, so the envelope opens in one call of the same instance. */
  readonly seal: Caller;
  /** A card's send (`device.card_pay`), off the JavaScript thread where the instance can. */
  readonly pay: (operation: string, args: TapeMap) => Promise<Outcome>;
  /** An import of the export file at `path` (`device.import_logins`), which a phone's instance reads itself. */
  readonly importFile: (operation: string, args: TapeMap, path: string) => Outcome;
  /** How many times the instance's `dropAll` has run. */
  readonly drops: () => number;
}

/** The kinds of object a handle names, as the core's `drop` checks them. */
type Kind =
  | "service_key"
  | "chain"
  | "activation"
  | "dev"
  | "device"
  | "vault_request"
  | "keyrelease"
  | "pairing"
  | "fill_key"
  | "view"
  | "trace_key"
  | "recording_part"
  | "backup_sealer"
  | "restore_key"
  | "backup_opener"
  | "home_channel"
  | "package_opening"
  | "file_list"
  | "rest_key"
  | "web_device"
  | "held"
  | "server_challenge"
  | "server_connection"
  | "proven"
  | "server_key"
  | "rotation"
  | "line_act"
  | "talk"
  | "alert_request"
  | "card_code";

function platformKeys(keys: readonly PlatformKey[]): TapeMap[] {
  return keys.map((key) => ({ role: required(key, "role", "a key's role"), pk: required(key, "pk", "a key's public half") }));
}

/** A marker the core named: `soft` or `dev`, anything else a broken answer. */
function deviceMarker(value: TapeValue | undefined): DeviceMarker {
  if (value !== "soft" && value !== "dev") {
    throw new SyloCryptoError("the core named a marker this package doesn't know");
  }
  return value;
}

/** The marker a call names, as the caller's own member, or null for none (the core refuses any other text). */
function marker(input: { readonly marker?: DeviceMarker }): DeviceMarker | null {
  return own(input, "marker") ?? null;
}

/** What this module knows of a held object. It is never a member of the object, so no caller reaches the instance's link or the handle
 * through the object: only this module's functions call with them, each building its arguments itself. */
interface Holding {
  readonly link: Link;
  readonly handle: number;
  readonly kind: Kind;
  /** The instance's `dropAll` count when it gave the object out: once it moves on, `dropAll` has dropped the object. */
  readonly drops: number;
  dropped: boolean;
}

const holdings = new WeakMap<Held, Holding>();

function holding(held: Held): Holding {
  const found = holdings.get(held);
  if (found === undefined) {
    throw new SyloCryptoError("not an object an instance gave out");
  }
  return found;
}

/** The handle of `held` for a call by `link`'s instance; another instance's handle, or a dropped one, is a broken contract. */
function handleOf(held: Held, link: Link): number {
  const { link: its, handle, dropped } = holding(held);
  if (its.owner !== link.owner) {
    throw new SyloCryptoError("a handle of another instance");
  }
  if (dropped) {
    throw new SyloCryptoError("this handle was dropped");
  }
  return handle;
}

function linkOf(held: Held): Link {
  return holding(held).link;
}

/** Ends a set of held records a call named or a refused call left (crypto objects spec, rule 194). The core consumes a set that a call names,
 * whatever comes of it, so this drops what is still there, and takes no error from a handle the core ended already. */
function endSet(set: Held): void {
  const held = holding(set);
  if (!held.dropped && held.drops === held.link.drops()) {
    try {
      mustOn(set, "drop", { kind: held.kind });
    } catch {
      // The core ended it with the call that named it: nothing is left to drop.
    }
  }
  held.dropped = true;
}

/** Marks a set of held records ended because a call that reached the core named it: the core consumes a set that a call names, whatever comes of
 * it (a call that is refused too long, or throws, never reaches the core, and `endSet` drops what is left). Makes no call. */
function consumedBy(set: Held): void {
  holding(set).dropped = true;
}

/** A pin's values (rule 349) as the core's operations take them. */
function pinnedArguments(pin: Pinned): TapeMap {
  return { first: pin.first, n: pin.n, line: pin.line, rotations: pin.rotations, identity: pin.identity, floor: pin.floor, epoch: pin.epoch };
}

function talkKeys(results: TapeMap): TalkKeys {
  return { rotations: number(results.rotations), n: number(results.n), pk: bytes(results.pk), spk: bytes(results.spk), apk: bytes(results.apk) };
}

function webTalkKeys(results: TapeMap): WebTalkKeys {
  return { rotations: number(results.rotations), n: number(results.n), pk: bytes(results.pk), spk: bytes(results.spk) };
}

function talkCard(results: TapeMap): TalkCard {
  return { account: bytes(results.account), head: results.head === undefined ? null : number(results.head), ...talkKeys(results) };
}

function talkCardName(results: TapeMap): TalkCardName {
  return { account: bytes(results.account), rotations: number(results.rotations), n: number(results.n) };
}

function logPlace(value: TapeValue | undefined): ChatLogPlace {
  const place = map(value);
  return { n: number(place.n), id: bytes(place.id) };
}

function runPlace(value: TapeValue | undefined): ChatRunPlace {
  const place = map(value);
  return { seq: number(place.seq), run: bytes(place.run) };
}

function chatLine(value: TapeValue): ChatLine {
  const { ids, held, cards } = map(value);
  const taken = list(cards).map((card): ChatCard => {
    const { card: signed, step, cut, statement } = map(card);
    return { card: bytes(signed), step: text(step) === "own" ? "own" : "brought", cut: runPlace(cut), statement: logPlace(statement) };
  });
  return held === undefined ? { ids: bytes(ids), held: null, unvouched: taken } : { ids: bytes(ids), held: number(held), cards: taken };
}

function groupHash(value: TapeValue | undefined, name: string): GroupHash {
  const hashed = map(value);
  return { n: number(hashed.n), hash: bytes(hashed[name]) };
}

function chatGroup(value: TapeValue | undefined): ChatGroup {
  const group = map(value);
  const members = list(group.members).map((one): GroupMember => {
    const member = map(one);
    const said = {
      account: bytes(member.account),
      admin: member.admin === true,
      since: number(member.since),
      first: bytes(member.first),
      name: groupHash(member.name, "me"),
    };
    return member.invite === undefined ? said : { ...said, invite: number(member.invite) };
  });
  const invited = list(group.invited).map((one): GroupInvited => {
    const { account, invite, by, first, at } = map(one);
    return { account: bytes(account), invite: number(invite), by: bytes(by), first: bytes(first), at: number(at) };
  });
  return { maker: bytes(group.maker), members, invited, named: groupHash(group.named, "named") };
}

function chatGroupArguments(group: ChatGroup): TapeMap {
  const members = group.members.map(
    ({ account, admin, since, invite, first, name }): TapeMap => ({
      account,
      admin,
      since,
      invite,
      first,
      name: { n: name.n, me: name.hash },
    }),
  );
  const invited = group.invited.map(({ account, invite, by, first, at }): TapeMap => ({ account, invite, by, first, at }));
  return { maker: group.maker, members, invited, named: { n: group.named.n, named: group.named.hash } };
}

function chatLog(value: TapeValue | undefined): ChatLog {
  const log = map(value);
  const accounts = list(log.accounts).map((person): ChatPerson => {
    const { account, last, lines, other } = map(person);
    const said = { account: bytes(account), last: bytes(last), lines: list(lines).map(chatLine) };
    return other === undefined ? said : { ...said, other: bytes(other) };
  });
  const said = { chat: text(log.chat), ...logPlace(value), accounts };
  return log.group === undefined ? said : { ...said, group: chatGroup(log.group) };
}

/** A chat's log as the core's operations take it. */
function chatLogArguments(log: ChatLog): TapeMap {
  const accounts = log.accounts.map(({ account, last, lines, other }): TapeMap => {
    const kept = lines.map((line): TapeMap => {
      const taken = (line.held === null ? line.unvouched : line.cards).map(({ card, step, cut, statement }): TapeMap => {
        return { card, step, cut: runPlaceArguments(cut), statement: logPlaceArguments(statement) };
      });
      return { ids: line.ids, held: line.held ?? undefined, cards: taken };
    });
    return { account, last, lines: kept, other };
  });
  return { chat: log.chat, ...logPlaceArguments(log), accounts, group: log.group === undefined ? undefined : chatGroupArguments(log.group) };
}

function knownLineArguments(known: KnownLine): TapeMap {
  const statement = required(known, "statement", "the newest statement of the line you hold, or null for none");
  return { account: known.account, id: known.id, statement: statement === null ? null : logPlaceArguments(statement), line: [...(known.line ?? [])] };
}

function logPlaceArguments(place: ChatLogPlace | LinePlace): TapeMap {
  return { n: place.n, id: place.id };
}

function runPlaceArguments(place: ChatRunPlace): TapeMap {
  return { seq: place.seq, run: place.run };
}

function chatKeySet(value: TapeValue | undefined): ChatKeySet {
  const set = map(value);
  const to = list(set.to).map((one) => ({ ...talkCardName(map(one)), box: bytes(map(one).box) }));
  const [chat, epoch, by, check] = [text(set.chat), number(set.epoch), talkCardName(map(set.by)), bytes(set.check)];
  const said: ChatKeySet = { chat, epoch, by, check, to, log: logPlace(set.log), at: number(set.at) };
  const out =
    set.out === undefined ? {} : { out: list(set.out).map((one) => ({ account: bytes(map(one).account), n: number(map(one).n), id: bytes(map(one).id) })) };
  const missed =
    set.missed === undefined
      ? {}
      : { missed: list(set.missed).map((one) => ({ account: bytes(map(one).account), epoch: number(map(one).epoch), box: bytes(map(one).box) })) };
  return { ...said, ...out, ...missed, ...(set.name === undefined ? {} : { name: bytes(set.name) }) };
}

function chatMessage(value: TapeValue | undefined): ChatMessage {
  const said = map(value);
  const card = map(said.card);
  const message = {
    chat: text(said.chat),
    epoch: number(said.epoch),
    from: bytes(said.from),
    card: { rotations: number(card.rotations), n: number(card.n) },
    id: bytes(said.id),
    count: number(said.count),
    prev: bytes(said.prev),
    words: text(said.words),
    seen: runPlace(said.seen),
    log: logPlace(said.log),
    at: number(said.at),
    ...(said.mentions === undefined ? {} : { mentions: list(said.mentions).map(bytes) }),
  };
  return said.reply === undefined ? message : { ...message, reply: bytes(said.reply) };
}

/** A contact card (people spec, rule 55): what one person shows a contact. `to` is 32 zero bytes and `rev` 0 for an invite card. `name`
 * and `creature` are the writer's own word; a reader draws a creature it doesn't know as the hedgehog. */
export interface ContactCard {
  readonly from: Uint8Array;
  readonly to: Uint8Array;
  readonly rev: number;
  readonly name: string;
  readonly creature: string;
  /** `MM-DD` or `YYYY-MM-DD`, when the writer shares it. */
  readonly birthday?: string;
  readonly at: number;
}

/** A contact photo (people spec, rule 61): what a person may show a contact beside their card. `jpeg` is absent once they took it away. */
export interface ContactPhoto {
  readonly from: Uint8Array;
  readonly to: Uint8Array;
  readonly rev: number;
  /** A clean JPEG of at most 16384 bytes, as `cleanPhoto` gives one. */
  readonly jpeg?: Uint8Array;
  readonly at: number;
}

/** The members of each item with words (people spec, rule 64). `re` is the 16-byte id of the item meant. */
export interface ItemMembers {
  readonly request: { readonly text: string };
  readonly ask: { readonly text: string };
  readonly answer: { readonly re: Uint8Array; readonly did: "on_it" | "seen" } | { readonly re: Uint8Array; readonly text: string };
  readonly withdraw: { readonly re: Uint8Array };
}

/** An item's kind and what its body says, as `writeItemBody` takes and `readItemBody` gives them. */
export type ItemBody = { readonly [K in keyof ItemMembers]: { readonly kind: K; readonly members: ItemMembers[K] } }[keyof ItemMembers];

/** What `SyloCrypto.verifyPerson` gives. `moved` true: the contact handed on to a new identity and the caller follows no handoff, so it
 * gets the statement before the handoff and nothing to pin or seal to. `moved` false: where the walk ended, and the card when one was
 * served. */
export type PersonChecked =
  | { readonly moved: true; readonly n: number; readonly line: Uint8Array }
  | (Omit<Pinned, "epoch"> & { readonly moved: false; readonly card: PersonCard | null });

/** Where a walk of a line ended (rule 350): the id of statement 0, and the last statement's number, id, `rotations`, `identity` and `floor`. */
function walked(results: TapeMap): Omit<Pinned, "epoch"> {
  return {
    first: bytes(results.first),
    n: number(results.n),
    line: bytes(results.line),
    rotations: number(results.rotations),
    identity: bytes(results.identity),
    floor: number(results.floor),
  };
}

/** A Remote grant's members (rule 308) as the core's operations take them. */
function remoteGrantArgs(input: RemoteGrantMembers): TapeMap {
  return { account: input.account, bundle: input.bundle, on: input.on, seq: input.seq, nbf: input.nbf };
}

/** Calls `operation` on `held`: its own handle goes last, over any member of `args` of that name. */
function callOn(held: Held, operation: string, args: TapeMap): Outcome {
  const link = linkOf(held);
  return link.call(operation, { ...args, handle: handleOf(held, link) });
}

/** `callOn` for an operation that seals what its caller gives. */
function sealOn(held: Held, operation: string, args: TapeMap): Outcome {
  const link = linkOf(held);
  return link.seal(operation, { ...args, handle: handleOf(held, link) });
}

function mustOn(held: Held, operation: string, args: TapeMap): TapeMap {
  return must(operation, callOn(held, operation, args));
}

/** The handle of a chain `held`'s call takes along, which must be of `held`'s instance. */
function chainOf(held: Held, chain: BundleChain): number {
  return handleOf(chain, linkOf(held));
}

/** Calls `operation` with `chain`: its handle goes last, over any member of `args` of that name. */
function callWith(chain: BundleChain, operation: string, args: TapeMap): Outcome {
  return linkOf(chain).call(operation, { ...args, chain: chainOf(chain, chain) });
}

/** `callWith` for an operation that seals what its caller gives. */
function sealWith(chain: BundleChain, operation: string, args: TapeMap): Outcome {
  return linkOf(chain).seal(operation, { ...args, chain: chainOf(chain, chain) });
}

/** Whether an object an instance gave out is gone: dropped, by itself or with everything the instance held, or used up by the call that named
 * it. A holder that lent some of an instance's objects asks this before it renews the instance. */
export function isDropped(held: { drop(): void }): boolean {
  const { dropped, drops, link } = holding(held as Held);
  return dropped || drops !== link.drops();
}

/** Something an instance holds behind a handle. Each subclass seals itself when made, as `SyloCrypto` does, and for the same reason. */
abstract class Held {
  constructor(link: Link, handle: number, kind: Kind) {
    holdings.set(this, { link, handle, kind, drops: link.drops(), dropped: false });
  }

  /** Drops the object, wiping any key it held. Once it is dropped, by this or by its instance's `dropAll`, dropping it again does nothing: a
   * cleanup in a `finally` then never throws over the error that brought it there. */
  drop(): void {
    const held = holding(this);
    if (!held.dropped && held.drops === held.link.drops()) {
      mustOn(this, "drop", { kind: held.kind });
    }
    held.dropped = true;
  }
}

/** The edge's service key, held in the instance. */
export class ServiceKey extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "service_key");
    Object.seal(this);
  }

  /** The public key the backend's list holds for this key. */
  publicKey(): Uint8Array {
    return bytes(mustOn(this, "service_key.public", {}).public);
  }

  /** The signature of a service request (backend API spec, rule 13), in the environment of the instance that holds the key. A field holding a
   * line feed is a broken contract: no request has one. */
  sign(request: ServiceRequest): Uint8Array {
    sameEnvironment(request, linkOf(this).environment);
    const args = {
      key: request.key,
      method: request.method,
      target: request.target,
      account: request.account,
      intent: own(request, "intent") ?? null,
      time: request.time,
      nonce: request.nonce,
      ...bodyArguments(request),
    };
    return bytes(mustOn(this, "service_key.sign", args).signature);
  }

  /** The place token the edge answers `GET /v1/place` with (backend API spec, rule 141), signed with this key over its own first line, in the
   * environment of the instance that holds the key. A region or a city that doesn't fit is left out; a key name that isn't id text, a country
   * that isn't two characters from A to Z and 0 to 9, or an `at` that isn't a time is a broken contract. */
  signPlace(place: PlaceRequest): PlaceToken {
    const args = { key: place.key, at: place.at, country: place.country, region: own(place, "region") ?? null, city: own(place, "city") ?? null };
    const token = map(mustOn(this, "service_key.sign_place", args).token);
    return {
      country: text(token.country),
      ...(token.region === undefined ? {} : { region: text(token.region) }),
      ...(token.city === undefined ? {} : { city: text(token.city) }),
      at: number(token.at),
      key: text(token.key),
      sig: text(token.sig),
    };
  }
}

/** A nonce the core drew for one server proof asked over HTTP (crypto objects spec, rule 364): `verifyServerProof` spends it. */
export class ServerChallenge extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "server_challenge");
    Object.seal(this);
  }
}

/** A connection's nonce, held in the instance until it is dropped (crypto objects spec, rule 364). Dropping it drops every proven activation its
 * proofs gave. */
export class ServerConnection extends Held {
  readonly #proven: ProvenActivation[] = [];

  constructor(link: Link, handle: number) {
    super(link, handle, "server_connection");
    Object.seal(this);
  }

  /** Checks a `welcome`'s or a `rekey`'s server proof for the activation key object the same frame carries (crypto objects spec, rule 364), and
   * gives the proven activation it vouches for (rule 369), which lives no longer than this connection. */
  verify(input: {
    readonly proof: Uint8Array;
    readonly activationKey: Uint8Array;
  }): Result<VerifiedServerProof & { readonly proven: ProvenActivation; readonly aud: Uint8Array }> {
    const link = linkOf(this);
    const outcome = link.call("server_proof.verify", { connection: handleOf(this, link), proof: input.proof, activationKey: input.activationKey });
    return result(outcome, (results) => {
      const proven = new ProvenActivation(link, number(results.proven));
      this.#proven.push(proven);
      return { ...verifiedServerProof(results), proven, aud: bytes(results.aud) };
    });
  }

  override drop(): void {
    super.drop();
    for (const proven of this.#proven) {
      holding(proven).dropped = true;
    }
  }
}

/** A proven activation (crypto objects spec, rule 369): an activation a connection's server proof vouched for. A marked device seals keys
 * and names an activation only through one of these. */
export class ProvenActivation extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "proven");
    Object.seal(this);
  }
}

/** A person's server's identity key, held in the instance (crypto objects spec, rule 368): it signs server proofs and nothing else. */
export class ServerKey extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "server_key");
    Object.seal(this);
  }

  /** Its identity, id and fingerprint, as the server prints them at start. */
  public(): { readonly identity: Uint8Array; readonly server: Uint8Array; readonly fingerprint: string } {
    const results = mustOn(this, "server_key.public", {});
    return { identity: bytes(results.identity), server: bytes(results.server), fingerprint: text(results.fingerprint) };
  }

  /** A server proof for a device's nonce (crypto objects spec, rule 363), in the environment of the instance that holds the key. `invalid_object`
   * for members out of their form, such as an origin, `connect` or `api` on another host. */
  prove(members: ServerProofMembers): Result<{ readonly proof: Uint8Array }> {
    const args: TapeMap = {
      use: members.use,
      nonce: members.nonce,
      origin: members.origin,
      connect: members.connect,
      api: members.api,
      release: members.release,
      apiVersion: members.apiVersion,
      code: members.code,
      ...(own(members, "aud") === undefined ? {} : { aud: members.aud ?? null }),
      ...(own(members, "account") === undefined ? {} : { account: members.account ?? null }),
      proves: own(members, "proves") === true,
    };
    return result(callOn(this, "server_key.prove", args), (results) => ({ proof: bytes(results.proof) }));
  }
}

/** A passing server proof's results, as the core gives them. */
/** A refused proof as the core reported it: `fingerprint` only beside `server_changed`, `origin` only beside `wrong_origin`, nothing else. */
function serverProofRefusal(code: string, report: TapeMap | undefined): ServerProofRefusal {
  if (report === undefined) {
    return { ok: false, code };
  }
  const named = Object.keys(report).filter((name) => name !== "code");
  if (code === "server_changed" && named.length === 1 && named[0] === "fingerprint") {
    return { ok: false, code, fingerprint: text(report.fingerprint) };
  }
  if (code === "wrong_origin" && named.length === 1 && named[0] === "origin") {
    return { ok: false, code, origin: text(report.origin) };
  }
  throw new SyloCryptoError(`a server proof's refusal ${code} reported what its rule doesn't let it`);
}

function verifiedServerProof(results: TapeMap): VerifiedServerProof {
  const env = text(results.env);
  const code = text(results.code);
  if ((env !== "production" && env !== "staging") || (code !== "email" && code !== "printed")) {
    throw new SyloCryptoError("the core gave a server proof's members this package doesn't know");
  }
  return {
    server: bytes(results.server),
    identity: bytes(results.identity),
    fingerprint: text(results.fingerprint),
    env,
    origin: text(results.origin),
    connect: text(results.connect),
    api: text(results.api),
    release: text(results.release),
    apiVersion: text(results.apiVersion),
    code,
    proves: results.proves === true,
  };
}

/** The proven activation a call names, as its handle, or nothing (crypto objects spec, rule 369). */
function provenArgument(held: Held, proven: ProvenActivation | undefined): TapeMap {
  return proven === undefined ? {} : { proven: handleOf(proven, linkOf(held)) };
}

/** Where intent keys go (crypto objects spec, rules 74 and 369): an activation key object's bytes, or a proven activation, which a marked device
 * takes in place of bytes. */
export type IntentKeysTo =
  | { readonly activationKey: Uint8Array; readonly proven?: undefined }
  | { readonly proven: ProvenActivation; readonly activationKey?: undefined };

function intentKeysArguments(held: Held, input: IntentKeysTo & { readonly intent: Uint8Array }): TapeMap {
  const to = input.proven === undefined ? { activationKey: input.activationKey } : provenArgument(held, input.proven);
  return { ...to, intent: input.intent };
}

/** A verified bundle chain, held in the instance. */
export class BundleChain extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "chain");
    Object.seal(this);
  }

  /** Checks one more head after the last, as rule 65 checks each, with the verifier the chain was opened with; on a refusal the chain is
   * unchanged. */
  extend(head: Uint8Array): Result<ChainSummary> {
    return result(callWith(this, "chain.extend", { head }), summary);
  }

  /** Checks the chain against a pin (rule 66). */
  checkPin(pin: Pin): Result<Empty> {
    return result(callWith(this, "chain.check_pin", { pinned: pinArguments(pin) }), () => ({}));
  }

  /** What a verifier keeps with its pin (rules 331, 338, 339 and 342): the current identity, the trusted signers, the count of rotation
   * heads and each scope's rotation epoch, and `kinds`, what each head is, which rule 341 reads: the spec's `chain_state`. */
  state(): ChainState {
    const results = must("chain.state", callWith(this, "chain.state", {}));
    return {
      identity: bytes(results.identity),
      recovery: orNull(results.recovery, bytes),
      trusted: list(results.trusted).map(bytes),
      rotations: number(results.rotations),
      floors: scopeList(results.floors),
      kinds: list(results.kinds).map((kind) => headKind(text(kind))),
    };
  }

  /** What this chain says for its line after its last head (rules 356 and 358), and which head last moved it. */
  lineState(): LineState {
    const results = must("chain.line_state", callWith(this, "chain.line_state", {}));
    return {
      seq: number(results.seq),
      rotation: results.rotation === true,
      rotations: number(results.rotations),
      head: bytes(results.head),
      identity: bytes(results.identity),
      floor: number(results.floor),
      set: list(results.set).map(bytes),
    };
  }

  /** Checks a peer card against this chain, its account's own (rule 347): the backend before it stores one, the account's devices, and its
   * own Sylo before it signs with the card's epoch. `wrong_account`, `invalid_key`, `old_identity` for a card an identity a rotation
   * replaced signed, `bad_signature`, `key_mismatch` for keys that aren't the last head's `peers` epoch entry's, `rotated_epoch`. */
  verifyOwnCard(card: Uint8Array): Result<{ readonly account: Uint8Array; readonly epoch: number; readonly kid: Uint8Array; readonly spk: Uint8Array }> {
    return result(callWith(this, "peer_card.verify", { card }), (results) => ({
      account: bytes(results.account),
      epoch: number(results.epoch),
      kid: bytes(results.kid),
      spk: bytes(results.spk),
    }));
  }

  /** Checks a talk card against this chain, its account's own (rule 376): the backend before it stores one, and the account's devices before
   * they use the record it names (rule 374). `wrong_account`; `invalid_key`; `old_identity` for a card an identity a rotation replaced
   * signed; `bad_signature`; `stale_card` for a card of another number of rotations than this chain holds. */
  verifyOwnTalkCard(card: Uint8Array): Result<TalkCard> {
    return result(callWith(this, "talk_card.verify_own", { card }), talkCard);
  }

  /** Whether the account's talk card is owed a turn (crypto objects spec, rule 391): this chain, the account's own, holds a web entry that a head at
   * or after the `head` of `card`, the account's newest talk card, listed and that its last head doesn't, so a browser listed when that card was
   * made, or after, has left since. The device then makes the next talk keys (`makeTalk`), sends their card, wraps them for the browsers still
   * listed and puts the card in every chat. A card with no `head` counts as 0. `verifyOwnTalkCard`'s codes for `card`. A native instance alone. */
  talkTurnOwed(card: Uint8Array): Result<{ readonly owed: boolean }> {
    return result(callWith(this, "talk_card.turn_owed", { card }), (results) => ({ owed: results.owed === true }));
  }

  /** Checks a line against this chain, its account's own (rule 358): `held`, the whole line already held, from its statement 0, and
   * `statements`, what follows it. The tip must state the chain's last head and each statement before it the head before that changes the
   * trusted set or rotates, so a line neither skips a head nor lags the chain. A first statement where a line is held starts the line over
   * (`replaced`), when it was signed after the held one (`stale_line` otherwise). `line_mismatch` for a statement that says something the
   * chain doesn't; `line_broken`, `unknown_key` and `bad_signature` as rule 356 checks each statement. `now` is always given. A caller
   * that stores the line, the backend, gives its clock, so that a first statement signed more than two minutes ahead of it is refused
   * (`not_yet_valid`). A device or a Sylo that only reads its own line gives null, on purpose. */
  verifyOwnLine(input: { readonly held: readonly Uint8Array[]; readonly statements: readonly Uint8Array[]; readonly now: number | null }): Result<{
    readonly n: number;
    readonly line: Uint8Array;
    readonly replaced: boolean;
  }> {
    const args = { held: [...input.held], statements: [...input.statements], now: input.now };
    return result(callWith(this, "peer_line.verify", args), (results) => ({
      n: number(results.n),
      line: bytes(results.line),
      replaced: results.replaced === true,
    }));
  }

  /** Checks a contact pin against this chain, the reader's own, and the pin it holds for the same contact, if any (rule 349). `stale_pin` for
   * a pin signed before a rotation of this account, or behind the held one; `unknown_key`; `wrong_key_role` for a web entry's key;
   * `contact_mismatch` for another statement 0, or another statement at the held pin's number. A held pin that doesn't pass these checks
   * itself is left out. */
  verifyContactPin(input: {
    readonly pin: Uint8Array;
    readonly held?: Uint8Array;
  }): Result<Pinned & { readonly contact: Uint8Array; readonly device: Uint8Array; readonly role: KeyRole }> {
    return result(callWith(this, "contact_pin.verify", { pin: input.pin, held: input.held ?? null }), (results) => ({
      ...walked(results),
      epoch: number(results.epoch),
      contact: bytes(results.contact),
      device: bytes(results.device),
      role: keyRole(results.role),
    }));
  }

  /** Whether an object whose pinned chain is `kept` (null after a pin reset) takes this chain, the one the backend serves, with the object's
   * rotation record (rules 341 and 342). A chain that follows on from the pinned one is taken as rule 66 says; one that parts from it only
   * when it holds a rotation head after their newest common head and every head the object keeps after that one is plain: `bundle_fork`
   * otherwise, `stale_bundle` for fewer rotation heads than the record or a chain that ends before the pin. */
  replaceFork(input: { readonly kept: BundleChain | null; readonly rotations: number }): Result<Empty> {
    const kept = input.kept === null ? null : chainOf(this, input.kept);
    return result(callWith(this, "chain.replace_fork", { kept, rotations: input.rotations }), () => ({}));
  }

  /** The last head: its devices, their keys and its epochs, with their key ids. */
  last(): ChainHead {
    const results = must("chain.last", callWith(this, "chain.last", {}));
    return {
      ...summary(results),
      at: number(results.at),
      identity: bytes(results.identity),
      wrap: orNull(results.wrap, bytes),
      devices: list(results.devices).map((device) => ({
        id: bytes(map(device).id),
        dev: map(device).dev === true,
        soft: map(device).soft === true,
        keys: list(map(device).keys).map((key) => ({ role: text(map(key).role), alg: text(map(key).alg), pk: bytes(map(key).pk), kid: bytes(map(key).kid) })),
      })),
      scopes: list(results.scopes).map(epochEntry),
      vault: orNull(results.vault, number),
    };
  }

  /** Where the chain's epoch links go (crypto objects spec, rule 291): for each, its scope, the older epoch it reaches and the newer one whose
   * secret opens it. The links themselves stay in the core. */
  links(): readonly { readonly scope: string; readonly epoch: number; readonly to: number }[] {
    return list(must("chain.links", callWith(this, "chain.links", {})).links).map((link) => ({
      scope: text(map(link).scope),
      epoch: number(map(link).epoch),
      to: number(map(link).to),
    }));
  }

  /** What the chain holds, in bytes, as the core counts it, for a cache that weighs what it keeps: about half of the memory holding it takes,
   * or more (49% to 96% in the shapes measured), so allow for twice the count. Rule 65 bounds it over the chain's life (`chain_too_large`); a
   * chain at both bounds counts about 100 KB. */
  bytes(): number {
    return number(must("chain.bytes", callWith(this, "chain.bytes", {})).bytes);
  }

  /** A scope's current epoch at `now` (crypto objects spec, rule 24); `no_current_epoch` when it has none. */
  currentEpoch(scope: string, now: number): Result<EpochEntry> {
    return result(callWith(this, "chain.current_epoch", { scope, now }), (results) => epochEntry(results));
  }

  /** The vault's security version, as a device reads it from its chain, head by head (rule 120): 0 before the vault is added, which a device
   * then adds (`signVaultHead`); `vault_downgrade` for a head that left it out or lowered it, `invalid_object` for one that isn't a version,
   * `vault_unsupported` for one above what this version knows. A device reads and writes vault records only at 1. */
  vaultSecurity(): Result<{ readonly security: number }> {
    return result(callWith(this, "chain.vault_security", {}), (results) => ({ security: number(results.security) }));
  }

  /** Checks a request proof against the chain and the digest of the request it came with (rule 95). */
  verifyRequestProof(input: {
    readonly proof: Uint8Array;
    readonly request: Uint8Array;
    readonly presence: boolean;
    readonly now?: number;
  }): Result<VerifiedRequestProof> {
    const args = { proof: input.proof, request: input.request, presence: input.presence, now: own(input, "now") ?? null };
    return result(callWith(this, "request_proof.verify", args), (results) => ({
      device: bytes(results.device),
      role: text(results.role),
      at: number(results.at),
      nonce: bytes(results.nonce),
    }));
  }

  /** Checks a connection proof (rule 53): against the chain, the activation's key object id and the connection's challenge. `now` is the
   * verifier's clock, which a web device's keys need (rule 251): without it none of them is known. Request proofs and cancels take it too. */
  verifyConnection(input: {
    readonly proof: Uint8Array;
    readonly activation: Uint8Array;
    readonly challenge: Uint8Array;
    readonly now?: number;
  }): Result<SignedBy> {
    const args = { proof: input.proof, activation: input.activation, challenge: input.challenge, now: own(input, "now") ?? null };
    return result(callWith(this, "connection.verify", args), (results) => ({ device: bytes(results.device), role: text(results.role) }));
  }

  /** Checks a web device's unlock statement and the resume proof presented with it on one connection (crypto objects spec, rules 295 and 296):
   * `proved` is the device whose background key proved the connection (rule 53), `activation` the id of the activation key object `welcome`
   * carried, `challenge` the connection's, and `now` the verifier's clock. The first code that applies is the answer, in rule 295's order. */
  verifyWebUnlock(input: {
    readonly statement: Uint8Array;
    readonly resume: Uint8Array;
    readonly proved: Uint8Array;
    readonly activation: Uint8Array;
    readonly challenge: Uint8Array;
    readonly now: number;
  }): Result<VerifiedUnlock> {
    const args = {
      statement: input.statement,
      resume: input.resume,
      proved: input.proved,
      activation: input.activation,
      challenge: input.challenge,
      now: input.now,
    };
    return result(callWith(this, "web_unlock.verify", args), (results) => ({
      device: bytes(results.device),
      id: bytes(results.id),
      at: number(results.at),
      until: number(results.until),
      be: results.be === true,
      bs: results.bs === true,
    }));
  }

  /** Checks an intent (rule 70) at `now`, in a role; a renewal with the intent it renews, against the verifier's cancel records (an empty list
   * for none). `proved` is the device whose key proved the connection or request the intent came on: a passkey's signature counts only with
   * its own web device's (crypto objects spec, rule 250), and without one it is `wrong_device`. The other checks of an object a passkey may
   * sign take `proved` the same way. */
  verifyIntent(
    input: {
      readonly intent: Uint8Array;
      readonly now: number;
      readonly parent?: Uint8Array;
      readonly cancelled: readonly CancelRecord[];
      readonly proved?: Uint8Array;
      /** The one-turn intents the home runtime used (crypto objects spec, rule 277): one among them is `already_used`. */
      readonly used?: readonly Uint8Array[];
    } & IntentRole,
  ): Result<VerifiedIntent> {
    // Read once: a getter answering differently each time would otherwise send one role and pick the activation by another.
    const as = input.as;
    const args = {
      intent: input.intent,
      now: input.now,
      as,
      activation: as === "activation" ? (input as Extract<IntentRole, { readonly as: "activation" }>).activation : null,
      parent: own(input, "parent") ?? null,
      cancelled: cancelRecords(input),
      proved: own(input, "proved") ?? null,
      used: [...(own(input, "used") ?? [])],
    };
    return result(callWith(this, "intent.verify", args), verifiedIntent);
  }

  /** Checks a service request's activation request (rule 104): under a session or sub-intent, from the activation its `aud` names; under a
   * routine, task or renewal intent, from the activation a release's receipt binds, checked with the Worker's key from the build. */
  verifyActivationRequest(input: {
    readonly intent: Uint8Array;
    readonly activation: Uint8Array;
    readonly proof: Uint8Array;
    readonly request: Uint8Array;
    readonly receipt?: { readonly receipt: Uint8Array; readonly keyreleasePk: Uint8Array };
  }): Result<VerifiedActivationRequest> {
    const receipt = own(input, "receipt");
    const args = {
      intent: input.intent,
      activation: input.activation,
      proof: input.proof,
      request: input.request,
      receipt: receipt?.receipt ?? null,
      keyreleasePk: receipt?.keyreleasePk ?? null,
    };
    return result(callWith(this, "activation_request.verify", args), (results) => ({
      activation: bytes(results.activation),
      at: number(results.at),
      nonce: bytes(results.nonce),
    }));
  }

  /** The members of a device-change statement after this chain's last head (rule 114), for a presence key to sign as `"device-change"`:
   * adding an entry (`add`, as an offer gave it), or removing a device by its id. */
  changeMembers(
    input: { readonly add: TapeMap; readonly at: number } | { readonly remove: Uint8Array; readonly at: number },
  ): Result<{ readonly members: TapeMap }> {
    const add = ownMember(input, "add");
    const remove = ownMember(input, "remove");
    return result(callWith(this, "chain.change_members", { add: add ?? null, remove: remove ?? null, at: input.at }), (results) => ({
      members: map(results.members),
    }));
  }

  /** Checks a browser's companion proof under its web intent (rule 118), with a connection's challenge as your Sylo checks one, or without, as
   * the key-release Worker does at a redemption. It gives the grant, as `verifyIntent` gives an intent. */
  verifyCompanion(input: {
    readonly intent: Uint8Array;
    readonly now: number;
    readonly cancelled: readonly CancelRecord[];
    readonly proof: Uint8Array;
    readonly activation: Uint8Array;
    readonly challenge?: Uint8Array;
  }): Result<VerifiedIntent> {
    const args = {
      intent: input.intent,
      now: input.now,
      cancelled: cancelRecords(input),
      proof: input.proof,
      activation: input.activation,
      challenge: own(input, "challenge") ?? null,
    };
    return result(callWith(this, "companion.verify", args), verifiedIntent);
  }

  /** Checks an extension's hands proof under its hands intent (rule 202), with the admission's challenge, which is required: a proof checked
   * without one would replay to the same activation for as long as the grant lasts. It gives the grant, as `verifyIntent` gives an intent,
   * with its `label`. */
  verifyHands(input: {
    readonly intent: Uint8Array;
    readonly now: number;
    readonly cancelled: readonly CancelRecord[];
    readonly proof: Uint8Array;
    readonly activation: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<VerifiedIntent> {
    const args = {
      intent: input.intent,
      now: input.now,
      cancelled: cancelRecords(input),
      proof: input.proof,
      activation: input.activation,
      challenge: input.challenge,
    };
    return result(callWith(this, "hands.verify", args), verifiedIntent);
  }

  /** A device's check of the fill key an extension signed (rule 206), before it seals a login to it: the hands intent the signed key names, as
   * rule 70 checks one with this device's own chain, clock and cancel records; then the signed key against the chain, the grant, the grant's
   * session key, the request's `run` and the clock. It gives the fill key to seal to, which `sealFill` then takes. Refuses, in this order: rule
   * 70's codes for the intent, `wrong_audience` for one that isn't a hands intent, the signed key's decoding, `wrong_account`,
   * `wrong_intent`, `unknown_key`, `bad_signature`, `wrong_run`, `expired`, `invalid_object` for a key that ends after the grant or more
   * than a day ahead. A device seals to an extension's host only after this has passed. */
  verifyHostFillKey(input: {
    readonly intent: Uint8Array;
    readonly now: number;
    readonly cancelled: readonly CancelRecord[];
    readonly signed: Uint8Array;
    readonly run: string;
  }): Result<VerifiedHostFillKey> {
    const args = { intent: input.intent, now: input.now, cancelled: cancelRecords(input), signed: input.signed, run: input.run };
    return result(callWith(this, "host_fill_key.verify", args), (results) => ({
      key: bytes(results.key),
      id: bytes(results.fill_key_id),
      kid: bytes(results.kid),
      run: text(results.run),
      start: text(results.start),
      keyExp: number(results.key_exp),
      grant: verifiedIntent(results),
    }));
  }

  /** Checks a cancel statement against this chain (rules 98 and 101): the heads the object kept, extended by those the device sent. */
  verifyCancel(cancel: Uint8Array, now?: number): Result<VerifiedCancel> {
    return result(callWith(this, "cancel.verify", { cancel, now: now ?? null }), (results) => {
      const names = text(results.names);
      if (names !== "intent" && names !== "routine" && names !== "task" && names !== "reset" && names !== "device") {
        throw new SyloCryptoError("the core named no cancel target");
      }
      return {
        id: bytes(results.id),
        names,
        target: results.target instanceof Uint8Array ? results.target : text(results.target),
        device: orNull(results.device, bytes),
        role: text(results.role),
      };
    });
  }

  /** Checks an approval (rule 78) for the command a handler runs, with how often it was used and when the handler's storage began (`since`,
   * which a production handler always has; null only for one that keeps no storage). */
  verifyApproval(input: {
    readonly approval: Uint8Array;
    readonly action: Uint8Array;
    readonly kind: string;
    readonly connection: string;
    readonly run: string;
    readonly now: number;
    readonly proved?: Uint8Array;
    readonly used: number;
    readonly since: number | null;
  }): Result<VerifiedApproval> {
    const args = {
      approval: input.approval,
      action: input.action,
      kind: input.kind,
      connection: input.connection,
      run: input.run,
      now: input.now,
      proved: own(input, "proved") ?? null,
      used: input.used,
      since: required(input, "since", "since is when the handler's storage began, or null for a handler that keeps none: every caller says which"),
    };
    return result(callWith(this, "approval.verify", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      count: number(results.count),
    }));
  }

  /** The handler's check of an approval for a payment request it opened (crypto objects spec, rule 155): `verifyApproval`'s checks for a
   * purchase through the request's id in its run, then `wrong_device` for a device whose keys are in software (`soft` or `dev`), then
   * `wrong_action` for a purchase other than the request's or not from the card store, or an approval for more than one payment or past the
   * purchase. A `passcode` key's approval is taken as a `biometric` one's. */
  verifyCardApproval(input: {
    readonly approval: Uint8Array;
    readonly action: Uint8Array;
    readonly request: PaymentRequest;
    readonly now: number;
    readonly proved?: Uint8Array;
    readonly used: number;
    readonly since: number | null;
  }): Result<VerifiedApproval> {
    const args = {
      approval: input.approval,
      action: input.action,
      request: paymentRequest(input.request),
      now: input.now,
      proved: own(input, "proved") ?? null,
      used: input.used,
      since: required(input, "since", "since is when the handler's storage began, or null for a handler that keeps none: every caller says which"),
    };
    return result(callWith(this, "approval.verify_card", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      count: number(results.count),
    }));
  }

  /** The paired Chrome's check of an approval for a sign-in request it holds (crypto objects spec, rule 294): `verifyApproval`'s checks for an
   * `sso` action through the request's id in its run, then `wrong_device` for a device whose keys are in software (`soft` or `dev`), then
   * `wrong_action` for an action other than the request's (its origin, top page, company or account), or an approval for more than one press
   * or for longer than the action or two minutes. A `passcode` key's approval is taken as a `biometric` one's. */
  verifySsoApproval(input: {
    readonly approval: Uint8Array;
    readonly action: Uint8Array;
    readonly request: SsoRequest;
    readonly now: number;
    readonly proved?: Uint8Array;
    readonly used: number;
    readonly since: number | null;
  }): Result<VerifiedApproval> {
    const args = {
      approval: input.approval,
      action: input.action,
      request: ssoRequest(input.request),
      now: input.now,
      proved: own(input, "proved") ?? null,
      used: input.used,
      since: required(input, "since", "since is when the checker's storage began, or null for one that keeps none: every caller says which"),
    };
    return result(callWith(this, "approval.verify_sso", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      count: number(results.count),
    }));
  }

  /** The handler's check of an approval for a call it proposed (crypto objects spec, rule 163): `verifyApproval`'s checks for a call through
   * the call's id in its run, then `wrong_action` for an approval of more than one use. */
  verifyCallApproval(input: {
    readonly approval: Uint8Array;
    readonly action: Uint8Array;
    readonly call: string;
    readonly run: string;
    readonly now: number;
    readonly proved?: Uint8Array;
    readonly used: number;
    readonly since: number | null;
  }): Result<VerifiedApproval> {
    const args = {
      approval: input.approval,
      action: input.action,
      call: input.call,
      run: input.run,
      now: input.now,
      proved: own(input, "proved") ?? null,
      used: input.used,
      since: required(input, "since", "since is when the handler's storage began, or null for a handler that keeps none: every caller says which"),
    };
    return result(callWith(this, "approval.verify_call", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      count: number(results.count),
    }));
  }

  /** Checks a Remote grant (rule 309) against this chain, the host's linked `account`, `lastSeq` (the `seq` of the newest grant the host took, 0 for
   * none) and `now`: its decoding, `wrong_account`, `unknown_bundle_head`, `unknown_key` (a signer no head listed, or one the grant's own head had
   * already dropped; a signer a later head removed still passes), `wrong_key_role` (a web entry's key, or a background key turning Remote on),
   * `bad_signature`, `stale_item` for a `seq` not above `lastSeq`, and `not_yet_valid`. */
  verifyRemoteGrant(input: {
    readonly grant: Uint8Array;
    readonly account: Uint8Array;
    readonly lastSeq: number;
    readonly now: number;
  }): Result<VerifiedRemoteGrant> {
    const args = { grant: input.grant, account: input.account, lastSeq: input.lastSeq, now: input.now };
    return result(callWith(this, "remote_grant.verify", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      on: results.on === true,
      seq: number(results.seq),
      nbf: number(results.nbf),
    }));
  }

  /** Checks a host proof (rule 240) with the `host_hello` that carries it: its decoding, the account, its head and key, `wrong_key_role` for a
   * presence key (only the background key proves a host), its signature, `wrong_audience` for another activation, `wrong_host` for another
   * host than the one connecting, `not_yet_valid` and `expired` (five minutes after it was made), `expired` for a proof no later than `last`,
   * and `wrong_device` for another device than `device`. `last` and `device` are what the Sylo kept from the host's earlier proofs (rule 241),
   * null for a host it has taken none from: every caller says which. */
  verifyHostProof(input: {
    readonly proof: Uint8Array;
    readonly host: string;
    readonly activation: Uint8Array;
    readonly now: number;
    readonly last: number | null;
    readonly device: Uint8Array | null;
  }): Result<VerifiedHostProof> {
    const args = {
      proof: input.proof,
      host: input.host,
      activation: input.activation,
      now: input.now,
      last: required(input, "last", "last is the at of the host's last proof taken, or null for a host never taken: every caller says which"),
      device: required(input, "device", "device is the device the host's first proof named, or null for a host never taken: every caller says which"),
    };
    return result(callWith(this, "host_proof.verify", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      at: number(results.at),
    }));
  }

  /** The account's home (crypto objects spec, rule 267): the device the last head names, or null for a Sylo in the cloud. Where the Sylo
   * lives is read from the chain alone, never from the backend's or the relay's word. */
  home(): Uint8Array | null {
    return orNull(must("chain.home", callWith(this, "chain.home", {})).device, bytes);
  }

  /** Checks a home ticket (rule 269) before a channel opens, or at the tunnel's hello: `last` is the newest ticket taken for the account, null
   * for none; a ticket older than it is `old_ticket`. */
  verifyHomeTicket(input: {
    readonly ticket: Uint8Array;
    readonly now: number;
    readonly last: { readonly at: number; readonly id: Uint8Array } | null;
  }): Result<VerifiedHomeTicket> {
    const last = required(input, "last", "last is the newest ticket taken for the account, or null for none: every caller says which");
    const args = { ticket: input.ticket, now: input.now, last: last === null ? null : { at: last.at, id: last.id } };
    return result(callWith(this, "home_ticket.verify", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      activation: bytes(results.activation),
      activationId: bytes(results.activationId),
      key: bytes(results.key),
      at: number(results.at),
      exp: number(results.exp),
    }));
  }

  /** Checks a tunnel proof (rule 271) with the hello that carries it: the challenge the relay sent, the id of the hello's ticket, and the `at`
   * of the last tunnel proof taken for the account, null for none. */
  verifyTunnelProof(input: {
    readonly proof: Uint8Array;
    readonly challenge: Uint8Array;
    readonly ticket: Uint8Array;
    readonly now: number;
    readonly last: number | null;
  }): Result<{ readonly id: Uint8Array; readonly device: Uint8Array; readonly at: number }> {
    const args = {
      proof: input.proof,
      challenge: input.challenge,
      ticket: input.ticket,
      now: input.now,
      last: required(input, "last", "last is the at of the last tunnel proof taken, or null for none: every caller says which"),
    };
    return result(callWith(this, "tunnel_proof.verify", args), (results) => ({ id: bytes(results.id), device: bytes(results.device), at: number(results.at) }));
  }

  /** Checks a channel proof (rule 274), the first message of a home channel, against the channel's hash: a device's, or a browser's under
   * the web or hands grant it names, which the runtime gives as `intent` with its cancel records. */
  verifyChannelProof(input: {
    readonly proof: Uint8Array;
    readonly hash: Uint8Array;
    readonly now: number;
    readonly intent?: Uint8Array;
    readonly cancelled: readonly CancelRecord[];
  }): Result<ChannelOpener> {
    const args = { proof: input.proof, hash: input.hash, now: input.now, intent: own(input, "intent") ?? null, cancelled: cancelRecords(input) };
    return result(callWith(this, "channel_proof.verify", args), (results): ChannelOpener => {
      if (results.grant === undefined) {
        return { by: "device", device: bytes(results.device), role: text(results.role) };
      }
      return {
        by: "grant",
        grant: bytes(results.grant),
        kind: text(results.kind),
        scopes: scopeList(results.scopes),
        exp: number(results.exp),
        device: bytes(results.device),
        role: text(results.role),
      };
    });
  }

  /** Checks a move statement (rule 279): `taken` the ids of the statements taken whose `exp` hasn't passed, `current` the one of the move in
   * progress, null for none. */
  verifyHomeMove(input: {
    readonly move: Uint8Array;
    readonly now: number;
    readonly taken: readonly Uint8Array[];
    readonly current: Uint8Array | null;
  }): Result<VerifiedHomeMove> {
    const args = {
      move: input.move,
      now: input.now,
      taken: [...required(input, "taken", "taken is the move statements taken, or an empty list: every caller gives them")],
      current: required(input, "current", "current is the statement of the move in progress, or null for none: every caller says which"),
    };
    return result(callWith(this, "home_move.verify", args), (results) => ({
      id: bytes(results.id),
      to: typeof results.to === "string" ? "cloud" : bytes(results.to),
      device: bytes(results.device),
      role: text(results.role),
      exp: number(results.exp),
    }));
  }

  /** Checks a mailbox item against the one-turn intent it came with (rule 289), before anything is opened for it: rule 70's steps 1 to 7, then
   * `wrong_item` unless it is a one-turn session intent whose `!item` names this item's SHA-256 and `id`, then `expired` 7 days past its `exp`.
   * Its audience isn't checked, so an item is also taken under a later session. */
  verifyMailboxItem(input: { readonly intent: Uint8Array; readonly item: Uint8Array; readonly id: string; readonly now: number }): Result<VerifiedMailboxItem> {
    const args = { intent: input.intent, item: input.item, id: input.id, now: input.now };
    return result(callWith(this, "mailbox_item.verify", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      exp: number(results.exp),
    }));
  }

  /** Checks a home receipt (rule 281's steps 1 to 9) against the intent it releases under and the activation key object's id: what the
   * relay's gateway and the backend check of a home's background work. */
  verifyHomeReceipt(input: {
    readonly receipt: Uint8Array;
    readonly intent: Uint8Array;
    readonly activation: Uint8Array;
  }): Result<{ readonly id: Uint8Array; readonly seq: number; readonly scopes: readonly ScopeEpoch[]; readonly due: number }> {
    const args = { receipt: input.receipt, intent: input.intent, activation: input.activation };
    return result(callWith(this, "home_receipt.verify", args), (results) => ({
      id: bytes(results.id),
      seq: number(results.seq),
      scopes: scopeList(results.scopes),
      due: number(results.due),
    }));
  }

  /** Checks a home receipt in the home's chain of receipts (rule 281), as a device checks the Unlock Log: after `previous`, null for the first. */
  verifyHomeReceipts(input: {
    readonly receipt: Uint8Array;
    readonly previous: { readonly seq: number; readonly id: Uint8Array } | null;
  }): Result<{ readonly id: Uint8Array; readonly seq: number }> {
    const previous = required(input, "previous", "previous is the receipt before, or null for the first: every caller says which");
    const args = { receipt: input.receipt, previous: previous === null ? null : { seq: previous.seq, id: previous.id } };
    return result(callWith(this, "home_receipt.verify_chain", args), (results) => ({ id: bytes(results.id), seq: number(results.seq) }));
  }

  /** Checks a package's manifest with no key and no part (rule 283's steps 1 to 6): what a relay, which holds neither, checks of a
   * `package_ready` (the home spec, rule 11). Signed by the home device of the head it names, or by `activation`, the activation key object
   * of the cloud's export for a move to a computer; with `purpose` (and a move's `move`) step 6 compares them, and an activation signs only a
   * move's manifest either way. An importer checks the parts after, with `Activation.beginPackage`. */
  checkHomeManifest(input: {
    readonly manifest: Uint8Array;
    readonly activation?: Uint8Array;
    readonly purpose?: "backup" | "move";
    readonly move?: Uint8Array;
  }): Result<CheckedManifest> {
    const args = {
      manifest: input.manifest,
      signer: own(input, "activation") ?? null,
      purpose: own(input, "purpose") ?? null,
      move: own(input, "move") ?? null,
    };
    return result(callWith(this, "home_manifest.check", args), (results) => {
      const purpose = text(results.purpose);
      if (purpose !== "backup" && purpose !== "move") {
        throw new SyloCryptoError("the core named no package purpose");
      }
      return {
        package: bytes(results.package),
        purpose,
        move: orNull(results.move, bytes),
        seq: number(results.seq),
        storage: number(results.storage),
        parts: number(results.parts),
      };
    });
  }

  /** Starts part `part` of a package (rule 282): a backup of the part's context sealed with no secret to the current epoch of `core` at
   * `now`, at most 32 MiB of data, its segments sealed through the `BackupSealer`. */
  beginPackagePart(input: { readonly package: Uint8Array; readonly part: number; readonly now: number }): Result<{
    readonly backupSealer: BackupSealer;
    readonly backup: Uint8Array;
    readonly header: Uint8Array;
  }> {
    const args = { package: input.package, part: input.part, now: input.now };
    return result(callWith(this, "package.begin", args), (results) => ({
      backupSealer: new BackupSealer(linkOf(this), number(results.handle), bytes(results.backup)),
      backup: bytes(results.backup),
      header: bytes(results.header),
    }));
  }

  /** The handler's check of an approval signed on the device that acts (rule 243): `verifyApproval`'s checks for an action through the host
   * `host` in its run, with the approval's `!acting` taken, then `wrong_action` for an action without `!host-op` or an approval of more than
   * one use, `wrong_host` for an approval not marked with this host, and `wrong_device` for one signed on another device than `device`, the
   * one the host's verified proof named. From 1.42 the signer may be that device's background key as well as a presence key; `verifyApproval`
   * refuses an approval marked `!acting`, and a background key's. */
  verifyHostApproval(input: {
    readonly approval: Uint8Array;
    readonly action: Uint8Array;
    readonly kind: string;
    readonly host: string;
    readonly device: Uint8Array;
    readonly run: string;
    readonly now: number;
    readonly proved?: Uint8Array;
    readonly used: number;
    readonly since: number | null;
  }): Result<VerifiedApproval> {
    const args = {
      approval: input.approval,
      action: input.action,
      kind: input.kind,
      host: input.host,
      device: input.device,
      run: input.run,
      now: input.now,
      proved: own(input, "proved") ?? null,
      used: input.used,
      since: required(input, "since", "since is when the handler's storage began, or null for a handler that keeps none: every caller says which"),
    };
    return result(callWith(this, "approval.verify_host", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      count: number(results.count),
    }));
  }

  /** Checks a voice consent (rule 165) against the recording it came with and the passage the device showed: the consent's decoding, the
   * account, its head and key, `wrong_key_role` for a web entry's background key, its signature, `not_yet_valid` for a consent more than two minutes
   * ahead of `now`, then `wrong_take` for another recording or passage. */
  verifyVoiceConsent(input: {
    readonly consent: Uint8Array;
    readonly take: Uint8Array;
    readonly passage: string;
    readonly now: number;
    readonly proved?: Uint8Array;
  }): Result<VerifiedConsent> {
    const args = { consent: input.consent, take: input.take, passage: input.passage, now: input.now, proved: own(input, "proved") ?? null };
    return result(callWith(this, "consent.verify", args), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      at: number(results.at),
      ms: number(results.ms),
    }));
  }

  /** Checks a Transcendence envelope (rule 168), each time an action would go out under it: its decoding, the account, its head and key,
   * `wrong_key_role` for a background key, its signature, `not_yet_valid` and `expired`. */
  verifyEnvelope(input: { readonly envelope: Uint8Array; readonly now: number; readonly proved?: Uint8Array }): Result<VerifiedEnvelope> {
    return result(callWith(this, "transcendence.verify", { envelope: input.envelope, now: input.now, proved: own(input, "proved") ?? null }), verifiedEnvelope);
  }

  /** Whether a Transcendence envelope covers a call (rule 169): the envelope checked as `verifyEnvelope` checks it, the call's action object
   * decoded (`wrong_account` for another account's, `wrong_action` for an action that isn't a call), then its caps, with `used` the calls the
   * gate already placed under it since the start of the person's day. `covers` false names the first cap the call passes, `why`; such a
   * call needs an approval card. What the core can't see stays the gate's: a run started by outside content, and the level. */
  coversCall(input: {
    readonly envelope: Uint8Array;
    readonly action: Uint8Array;
    readonly now: number;
    readonly used: number;
    readonly proved?: Uint8Array;
  }): Result<{
    readonly envelope: VerifiedEnvelope;
    readonly covers: boolean;
    readonly why: Uncovered | null;
  }> {
    const args = { envelope: input.envelope, action: input.action, now: input.now, used: input.used, proved: own(input, "proved") ?? null };
    return result(callWith(this, "transcendence.covers", args), (results) => ({
      envelope: verifiedEnvelope(results),
      covers: results.covers === true,
      why: orNull(results.why, uncovered),
    }));
  }

  /** Whether one of a routine's allowances covers an action (rule 218): `intent` the routine's root intent, checked as the background role
   * checks it (an intent of another kind is `wrong_audience`), `allowances` the allowances object it names, if it names one (`wrong_allow`
   * for another, or one beside an intent that names none), the action object decoded (`wrong_account` for another account's), `command`
   * the proposing command (`mail send`), and `used` one entry per allowance, in their order (`invalid_object` otherwise). */
  coversRoutineAction(input: {
    readonly intent: Uint8Array;
    readonly allowances?: Uint8Array;
    readonly action: Uint8Array;
    readonly command: string;
    readonly now: number;
    readonly used: readonly RoutineUses[];
    /** Who started the work: the person (their message, their routine), or outside content, whose work no allowance covers. */
    readonly started: "person" | "outside";
  }): Result<RoutineCoverage> {
    const used = input.used.map((uses) => ({ run: uses.run, day: uses.day }));
    const args = {
      intent: input.intent,
      allowances: input.allowances ?? null,
      action: input.action,
      command: input.command,
      now: input.now,
      used,
      started: input.started,
    };
    return result(callWith(this, "intent.covers_routine", args), (results): RoutineCoverage => {
      const intent = bytes(results.intent);
      return results.covers === true
        ? { intent, covers: true, allowance: number(results.allowance) }
        : { intent, covers: false, why: routineUncovered(results.why) };
    });
  }

  /** Checks a move into the Locked folder (`lock-put`, rule 306): the account, head, key (`wrong_key_role` for a background key), the
   * signature, the device and its check, what it names (`wrong_item` for another lock or items, `key_mismatch` for another key id) and the
   * clock (`not_yet_valid`, `expired`). */
  verifyLockPut(input: {
    readonly statement: Uint8Array;
    readonly now: number;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly items: readonly string[];
    readonly proved?: Uint8Array;
  }): Result<VerifiedLockStatement> {
    const args = {
      statement: input.statement,
      now: input.now,
      lock: input.lock,
      kid: input.kid,
      items: [...input.items],
      proved: own(input, "proved") ?? null,
    };
    return result(callWith(this, "lock.verify_put", args), verifiedLockStatement);
  }

  /** Checks a password statement (`lock-pw`, rule 306) as `verifyLockPut` checks a move in, without items: `seq` is the number the Worker expects, and no
   * passkey signs it (`wrong_type` for another kind of statement, `wrong_item` for another number). */
  verifyLockPw(input: {
    readonly statement: Uint8Array;
    readonly now: number;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly seq: number;
  }): Result<{
    readonly id: Uint8Array;
    readonly device: Uint8Array;
    readonly role: string;
    readonly op: "set" | "remove";
    readonly generation: number;
    readonly request?: Uint8Array;
  }> {
    return result(callWith(this, "lock.verify_pw", { ...input }), (results) => ({
      id: bytes(results.id),
      device: bytes(results.device),
      role: text(results.role),
      op: text(results.op) === "set" ? "set" : "remove",
      generation: number(results.generation),
      ...(results.request === null || results.request === undefined ? {} : { request: bytes(results.request) }),
    }));
  }

  /** Checks an opening of the Locked folder (`lock-open`, rule 306) as `verifyLockPut` checks a move in, and that it names this activation
   * (`wrong_audience`) and this work (`wrong_item`). */
  verifyLockOpen(input: {
    readonly statement: Uint8Array;
    readonly now: number;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly items: readonly string[];
    readonly activation: Uint8Array;
    readonly work: string;
    readonly proved?: Uint8Array;
  }): Result<VerifiedLockStatement> {
    const args = {
      statement: input.statement,
      now: input.now,
      lock: input.lock,
      kid: input.kid,
      items: [...input.items],
      activation: input.activation,
      work: input.work,
      proved: own(input, "proved") ?? null,
    };
    return result(callWith(this, "lock.verify_open", args), verifiedLockStatement);
  }

  /** Checks a pre-approval (rule 222), and its renewal when the person's Sylo holds one, each time it would act under it: the pre-approval's
   * decoding, account, head, key (`wrong_key_role` for a background key) and signature; the renewal's, any device key signing, and
   * `wrong_parent` for one of another pre-approval, longer than it or past 30 days from it; then the window in force, `not_yet_valid` and
   * `expired`. */
  verifyPreapproval(input: {
    readonly preapproval: Uint8Array;
    readonly renewal?: Uint8Array;
    readonly now: number;
    readonly proved?: Uint8Array;
  }): Result<VerifiedPreapproval> {
    const args = { preapproval: input.preapproval, renewal: input.renewal ?? null, now: input.now, proved: own(input, "proved") ?? null };
    return result(callWith(this, "preapproval.verify", args), verifiedPreapproval);
  }

  /** Whether a pre-approval covers an action (rule 223): the pre-approval checked as `verifyPreapproval` checks it, the action object decoded
   * (`wrong_account` for another account's), then `outside`, `connection`, `permissions` (`perms` the connection's permissions version now),
   * `kind` (a purchase or a call), `attachments` and `per_day` (`used` the uses under pre-approvals of the connection today). */
  coversPreapprovedAction(input: {
    readonly preapproval: Uint8Array;
    readonly renewal?: Uint8Array;
    readonly action: Uint8Array;
    readonly now: number;
    readonly proved?: Uint8Array;
    readonly perms: number;
    readonly used: number;
    /** Who started the work: the person (their message, their routine), or outside content, whose work a pre-approval never covers. */
    readonly started: "person" | "outside";
  }): Result<PreapprovalCoverage> {
    const args = {
      preapproval: input.preapproval,
      renewal: input.renewal ?? null,
      action: input.action,
      now: input.now,
      proved: own(input, "proved") ?? null,
      perms: input.perms,
      used: input.used,
      started: input.started,
    };
    return result(callWith(this, "preapproval.covers", args), (results): PreapprovalCoverage => {
      const preapproval = verifiedPreapproval(results);
      return results.covers === true ? { preapproval, covers: true } : { preapproval, covers: false, why: preapprovalUncovered(results.why) };
    });
  }

  /** Checks a receipt of this chain's account (rule 87) with the Worker's key from the build, after the receipt before it. */
  verifyReceipt(input: { readonly keyreleasePk: Uint8Array; readonly receipt: Uint8Array; readonly previous?: VerifiedReceipt }): Result<VerifiedReceipt> {
    const given = own(input, "previous");
    const previous = given === undefined ? null : { id: given.id, seq: given.seq };
    const args = { keyreleasePk: input.keyreleasePk, receipt: input.receipt, previous };
    return result(callWith(this, "receipt.verify", args), (results) => ({ id: bytes(results.id), seq: number(results.seq) }));
  }

  /** Whether a log pin an entry carries counts (backend API spec, rule 75): by a known key some head listed, its signature valid. */
  logPinSigned(pin: { readonly seq: number; readonly hash: Uint8Array; readonly by: Uint8Array; readonly sig: Uint8Array }): {
    readonly signed: boolean;
    readonly current: boolean;
    readonly device: Uint8Array | null;
  } {
    const args = { pin: { seq: pin.seq, hash: pin.hash, by: pin.by, sig: pin.sig } };
    const results = must("chain.log_pin_signed", callWith(this, "chain.log_pin_signed", args));
    return { signed: results.signed === true, current: results.current === true, device: orNull(results.device, bytes) };
  }

  /** What a device's key signs for a log pin of this chain's account (backend API spec, rule 75). */
  logPinMessage(pin: LogHead): Uint8Array {
    return bytes(must("chain.log_pin_message", callWith(this, "chain.log_pin_message", { seq: pin.seq, hash: pin.hash })).message);
  }

  /** What became of a known key some head of this chain listed (backend API spec, rule 73); null for a key no head listed. */
  keyHistory(kid: Uint8Array): KeyHistory | null {
    const outcome = callWith(this, "chain.key_history", { kid });
    if (!outcome.ok) {
      throw new SyloCryptoError(`chain.key_history refused with ${outcome.code}`);
    }
    return orNull(outcome.value, (value) => {
      const history = map(value);
      return {
        device: bytes(history.device),
        current: history.current === true,
        deviceListed: history.deviceListed === true,
        unlisted: orNull(history.unlisted, (unlisted) => ({ seq: number(map(unlisted).seq), at: number(map(unlisted).at) })),
      };
    });
  }

  /** Seals an Unlock Log entry the backend or your Sylo writes (rules 59, 67 and 75): unauthenticated, to `core`'s current epoch at `now`. */
  sealLogEntry(input: { readonly entry: LogEvent; readonly at: number; readonly now: number }): Result<{ readonly envelope: Uint8Array }> {
    const args = { ...logEvent(input.entry), at: input.at, now: input.now };
    return result(sealWith(this, "log.seal_entry", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** Seals unauthenticated to a scope's current epoch: what waits in your Sylo's storage until it holds the secret (rule 34). */
  sealToCurrent(input: {
    readonly scope: string;
    readonly ctx: Context;
    readonly plaintext: Uint8Array;
    readonly now: number;
  }): Result<{ readonly envelope: Uint8Array }> {
    const args = { scope: input.scope, ctx: copied(input.ctx), plaintext: input.plaintext, now: input.now };
    return result(sealWith(this, "envelope.seal_to_current", args), (results) => ({ envelope: bytes(results.envelope) }));
  }
}

/** One run of the person's Durable Object: its recipient secret and signing key, and the scope secrets released to it, all held here. */
export class Activation extends Held {
  readonly #keyObject: Uint8Array;
  readonly #id: Uint8Array;

  constructor(link: Link, handle: number, keyObject: Uint8Array, id: Uint8Array) {
    super(link, handle, "activation");
    this.#keyObject = keyObject;
    this.#id = id;
    Object.seal(this);
  }

  /** The activation key object `welcome`, `rekey` and every service request under an intent carry (rule 43): a copy at each read, so no
   * caller can change what the next one sends. */
  get keyObject(): Uint8Array {
    return this.#keyObject.slice();
  }

  /** The id of the key object, which names this activation in an intent's or a receipt's `aud`; a copy at each read. */
  get id(): Uint8Array {
    return this.#id.slice();
  }

  /** The activation request for one service request under an intent (rule 103): its digest, and the request's own time and nonce. */
  signRequest(input: {
    readonly account: Uint8Array;
    readonly intent: Uint8Array;
    readonly request: Uint8Array;
    readonly at: number;
    readonly nonce: Uint8Array;
  }): Uint8Array {
    const args = { account: input.account, intent: input.intent, request: input.request, at: input.at, nonce: input.nonce };
    return bytes(mustOn(this, "activation.sign_request", args).request);
  }

  /** Verifies a session or sub-intent for this activation and opens its keys (rule 74); they stay here, by the intent's id. */
  openIntentKeys(input: {
    readonly chain: BundleChain;
    readonly intent: Uint8Array;
    readonly now: number;
    readonly sealed: Uint8Array;
    /** At home, the one-turn intents used (crypto objects spec, rule 277): a one-turn intent among them opens nothing (`already_used`). */
    readonly used?: readonly Uint8Array[];
  }): Result<VerifiedIntent & { readonly released: readonly ScopeEpoch[] }> {
    const args = { chain: chainOf(this, input.chain), intent: input.intent, now: input.now, sealed: input.sealed, used: [...(own(input, "used") ?? [])] };
    return result(callOn(this, "activation.open_intent_keys", args), (results) => ({ ...verifiedIntent(results), released: scopeList(results.released) }));
  }

  /** Opens a release from the key-release Worker (rule 86); its keys stay here, by the intent's id and the receipt's. A renewal's release
   * comes with `parent`, the intent it renews (verified when your Sylo asked), whose id must be the renewal's `parent` (`wrong_parent`): its
   * keys then serve that intent's routine or task, and stop when either signer leaves the chain. */
  openRelease(input: {
    readonly chain: BundleChain;
    readonly keyreleasePk: Uint8Array;
    readonly receipt: Uint8Array;
    readonly intent: Uint8Array;
    readonly parent?: Uint8Array;
    readonly release: Uint8Array;
  }): Result<{
    readonly released: readonly ScopeEpoch[];
    readonly receipt: Uint8Array;
    readonly intent: Uint8Array;
  }> {
    const args = {
      chain: chainOf(this, input.chain),
      keyreleasePk: input.keyreleasePk,
      receipt: input.receipt,
      intent: input.intent,
      parent: own(input, "parent") ?? null,
      release: input.release,
    };
    return result(callOn(this, "activation.open_release", args), (results) => ({
      released: scopeList(results.released),
      receipt: bytes(results.receipt),
      intent: bytes(results.intent),
    }));
  }

  /** Opens the releases of an opening of the Locked folder (rule 306): the `lock-open` statement checked as `verifyLockOpen` checks it for this
   * activation and `work`, then each item key opened. Gives the keys to hold in memory for that one work; nothing opens unless every check
   * passes and every release opens. */
  openLockReleases(input: {
    readonly chain: BundleChain;
    readonly statement: Uint8Array;
    readonly now: number;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly work: string;
    readonly releases: readonly { readonly item: string; readonly sealed: Uint8Array }[];
    readonly proved?: Uint8Array;
  }): Result<{ readonly keys: readonly { readonly item: string; readonly ik: Uint8Array }[] }> {
    const args = {
      chain: chainOf(this, input.chain),
      statement: input.statement,
      now: input.now,
      lock: input.lock,
      kid: input.kid,
      work: input.work,
      releases: input.releases.map((release) => ({ item: release.item, sealed: release.sealed })),
      proved: own(input, "proved") ?? null,
    };
    return result(callOn(this, "lock.open_releases", args), (results) => ({
      keys: list(results.keys).map((key) => {
        const entry = map(key);
        return { item: text(entry.item), ik: bytes(entry.ik) };
      }),
    }));
  }

  /** The activation's channel key (crypto objects spec, rule 268): the public half a ticket carries; the private half stays here, the
   * responder's static key of the activation's channels and nothing else. */
  channelKey(): Uint8Array {
    return bytes(mustOn(this, "activation.channel_key", {}).key);
  }

  /** Answers a client's message 1 as the home channel's responder (rule 272), for the account and the ticket the client verified, with a
   * fresh ephemeral key. The channel's keys stay in the instance, behind the `HomeChannel`. */
  respondChannel(input: { readonly account: Uint8Array; readonly ticket: Uint8Array; readonly message: Uint8Array }): Result<{
    readonly channel: HomeChannel;
    readonly message: Uint8Array;
    readonly hash: Uint8Array;
  }> {
    const link = linkOf(this);
    const args = { activation: handleOf(this, link), account: input.account, ticket: input.ticket, message: input.message };
    return result(link.call("home_channel.respond", args), (results) => ({
      channel: new HomeChannel(link, number(results.handle), bytes(results.hash)),
      message: bytes(results.message),
      hash: bytes(results.hash),
    }));
  }

  /** Opens a home's release from its keeper (rules 280 and 281): the home receipt checked against the head's home device's background key,
   * never the key set; its keys stay here, by the intent's id and the receipt's, as `openRelease` keeps a Worker's. */
  openHomeRelease(input: {
    readonly chain: BundleChain;
    readonly receipt: Uint8Array;
    readonly intent: Uint8Array;
    readonly parent?: Uint8Array;
    readonly release: Uint8Array;
  }): Result<{ readonly released: readonly ScopeEpoch[]; readonly receipt: Uint8Array; readonly intent: Uint8Array }> {
    const args = {
      chain: chainOf(this, input.chain),
      receipt: input.receipt,
      intent: input.intent,
      parent: own(input, "parent") ?? null,
      release: input.release,
    };
    return result(callOn(this, "activation.open_home_release", args), (results) => ({
      released: scopeList(results.released),
      receipt: bytes(results.receipt),
      intent: bytes(results.intent),
    }));
  }

  /** Checks a package's manifest against the chain and what the importer expects, and its file list, once (rules 283 and 288), and starts
   * opening it: its parts then go to the opening one at a time, in pieces, and open with the `core` secrets this activation holds. Nothing of
   * a part is opened before this passed, and only through the opening it gives. The file list goes to the core in pieces within half the
   * call cap (rule 298), checked with the codes it gives whole, so a package of any number of files is opened. */
  beginPackage(input: {
    readonly chain: BundleChain;
    readonly manifest: Uint8Array;
    readonly expected: ExpectedPackage;
    /** The file list, as the importer got it; absent for none (rule 283, step 8). */
    readonly files?: Uint8Array;
  }): Result<BegunPackage> {
    const expected = input.expected;
    const chain = chainOf(this, input.chain);
    const given = own(input, "files");
    const read = given === undefined ? undefined : readFileList(linkOf(this), given);
    const args = {
      chain,
      manifest: input.manifest,
      purpose: expected.purpose,
      move: own(expected, "move") ?? null,
      signer: own(expected, "signer") ?? null,
      list: read === undefined ? null : handleOf(read.reader, linkOf(this)),
    };
    let outcome: Outcome;
    try {
      outcome = callOn(this, "activation.begin_package", args);
    } finally {
      if (read !== undefined) {
        endSet(read.reader);
      }
    }
    return result(outcome, (results) => ({
      opening: new PackageOpening(linkOf(this), number(results.handle), this),
      package: bytes(results.package),
      seq: number(results.seq),
      storage: number(results.storage),
      parts: number(results.parts),
      files: read?.files ?? fileEntries(results.files),
    }));
  }

  /** Signs the manifest of a move to a computer's package with this activation's signing key (rule 283): the cloud's object exports while no
   * head names a home, so the computer that imports checks it against this activation, which it proved. Each part is given by its size and
   * SHA-256, which an exporter keeps of each part as it sends it. */
  signManifest(input: {
    readonly account: Uint8Array;
    readonly bundle: Uint8Array;
    readonly package: Uint8Array;
    readonly move: Uint8Array;
    readonly seq: number;
    readonly storage: number;
    readonly parts: readonly PackagePartSum[];
    readonly at: number;
  }): Result<{ readonly manifest: Uint8Array }> {
    const args = {
      account: input.account,
      bundle: input.bundle,
      package: input.package,
      move: input.move,
      seq: input.seq,
      storage: input.storage,
      parts: input.parts.map((part) => ({ size: part.size, hash: part.hash })),
      at: input.at,
    };
    return result(callOn(this, "activation.sign_manifest", args), (results) => ({ manifest: bytes(results.manifest) }));
  }

  /** Opens a record's or blob's envelope as your Sylo reads one at `now` (backend API spec, rules 32 and 34): `scope` and `ctx` from its own
   * request, with a key some live source gave (an intent before its `exp`, signed by a key the chain's last head still lists). */
  open(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly envelope: Uint8Array;
    readonly now: number;
  }): Result<Opened> {
    const args = { chain: chainOf(this, input.chain), scope: input.scope, ctx: copied(input.ctx), envelope: input.envelope, now: input.now };
    return result(callOn(this, "activation.open", args), (results) => ({ plaintext: bytes(results.plaintext), authenticated: results.authenticated === true }));
  }

  /** A login filled from its pod copy (rule 301): the stored copy (`item`, the vault record's `version` it was made from, its `sealed` envelope) opened
   * with the `logins` secret a live intent gave, checked against the chain's account and the request (the fill key, its `run`, the `fill` id, the
   * frame's `origin`, the top-level page's `top`, the request's `expires`), and sealed in base mode to the fill key at `now`. Gives the seal alone: the
   * copy and the password never leave the core. `wrong_recipient` when no live intent holds the copy's epoch, `never_fill`, `wrong_origin`,
   * `expired`, and the fill key's codes. `open` and `seal` refuse the scope `logins`. */
  sealPodFill(input: {
    readonly chain: BundleChain;
    readonly item: string;
    readonly version: number;
    readonly sealed: Uint8Array;
    readonly key: Uint8Array;
    readonly run: string;
    readonly fill: Uint8Array;
    readonly origin: string;
    readonly top: string;
    readonly expires: number;
    readonly now: number;
  }): Result<{ readonly sealed: Uint8Array }> {
    const args = {
      chain: chainOf(this, input.chain),
      item: input.item,
      version: input.version,
      sealed: input.sealed,
      key: input.key,
      run: input.run,
      fill: input.fill,
      origin: input.origin,
      top: input.top,
      expires: input.expires,
      now: input.now,
    };
    return result(callOn(this, "activation.seal_pod_fill", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** A login made for one sign-up (rule 361): with the `logins` secret of the current epoch a live intent gave, the request checked as `sealPodFill`
   * checks one (the fill key, its `run`, the `fill` id, the frame's `origin`, the top-level page's `top`, the request's `expires`; `wrong_origin` for a
   * top-level page of another login site than the frame), a password drawn in the core, a copy of rule 360 sealed to the epoch, and a fill of it sealed
   * to the fill key at `now`. Gives the copy's seal, its `item` and `domains`, and the fill's seal: no member holds the password. `wrong_recipient`
   * when no live intent holds the current epoch's secret, `no_current_epoch`, `expired`, `invalid_object` for a `username` that isn't a vault item's text. */
  makePodLogin(input: {
    readonly chain: BundleChain;
    readonly key: Uint8Array;
    readonly run: string;
    readonly fill: Uint8Array;
    readonly origin: string;
    readonly top: string;
    readonly expires: number;
    readonly now: number;
    readonly username?: string;
  }): Result<{ readonly item: string; readonly domains: readonly string[]; readonly copy: Uint8Array; readonly sealed: Uint8Array }> {
    const args = {
      chain: chainOf(this, input.chain),
      key: input.key,
      run: input.run,
      fill: input.fill,
      origin: input.origin,
      top: input.top,
      expires: input.expires,
      now: input.now,
      username: input.username ?? null,
    };
    return result(callOn(this, "activation.make_pod_login", args), (results) => ({
      item: text(results.item),
      domains: list(results.domains).map(text),
      copy: bytes(results.copy),
      sealed: bytes(results.sealed),
    }));
  }

  /** Seals authenticated to the scope's current epoch at `now`; `scope_not_granted` when no live source holds the secret the chain's last head
   * lists for it. */
  seal(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly plaintext: Uint8Array;
    readonly now: number;
  }): Result<{ readonly envelope: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), scope: input.scope, ctx: copied(input.ctx), plaintext: input.plaintext, now: input.now };
    return result(sealOn(this, "activation.seal", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** Signs and seals a peer item to another account (crypto objects spec, rule 352), as this account: with the `peers` secret of the epoch
   * of `own`, the account's own newest card, which a live sub-intent released. `own` is checked against the chain (rule 347) and against
   * the secret, whose peer signing key must be its `spk`; `card` is the receiver's, which the caller checked against its pin for them
   * (`verifyPerson`). `id` is 16 random bytes, new for each item and the same when an item is sealed again. It never signs under an older
   * epoch: `scope_not_granted` when no live source holds that card's epoch's secret. Then `invalid_object` for the item's members,
   * `unknown_kem`, `invalid_key`, and `too_large` for a body past 60000 bytes. `item` is the signed item inside the envelope (rule 351),
   * for the sender's own sealed record: it holds the words. The same item sealed again under the same `own` epoch gives the same `item`
   * byte for byte, to whichever card; under another epoch it is signed anew. `decodeObject("peer-item", item)` reads it. */
  sealPeerItem(input: {
    readonly chain: BundleChain;
    readonly own: Uint8Array;
    readonly card: Uint8Array;
    readonly to: Uint8Array;
    readonly id: Uint8Array;
    readonly kind: string;
    readonly at: number;
    readonly exp: number;
    readonly body: Uint8Array;
    readonly now: number;
  }): Result<{ readonly envelope: Uint8Array; readonly item: Uint8Array }> {
    const args = {
      chain: chainOf(this, input.chain),
      own: input.own,
      card: input.card,
      to: input.to,
      id: input.id,
      kind: input.kind,
      at: input.at,
      exp: input.exp,
      body: input.body,
      now: input.now,
    };
    return result(sealOn(this, "activation.seal_peer_item", args), (results) => ({ envelope: bytes(results.envelope), item: bytes(results.item) }));
  }

  /** Opens and checks a peer item sealed to this account (rule 353), with the `peers` secret of the epoch its header names, held under a
   * live sub-intent or reached through a rotation's link. `from` is the sender as the carrier named it when the envelope was stored;
   * `newest` the sender's newest card as this account's pin for the sender verifies it; `earlier` the card held just before, with
   * `learned`, when the newer one was first verified; `floor` the sender's floor; `stored` when the envelope was stored. `wrong_context`,
   * `item_mismatch`, `rotated_epoch`, `unknown_key` for an epoch above the newest card's (the caller asks for the sender's record and runs
   * this once more), `stale_sender_key`, `bad_signature`, `expired`. Whether the item was opened before is the caller's to know. `item` is the
   * signed item as its sender made it (rule 351), for the receiver's own sealed record: it holds the words, and `checkPeerItem` reads it. */
  openPeerItem(input: {
    readonly chain: BundleChain;
    readonly envelope: Uint8Array;
    readonly from: Uint8Array;
    readonly newest: Uint8Array;
    readonly earlier?: { readonly card: Uint8Array; readonly learned: number };
    readonly floor: number;
    readonly stored: number;
    readonly now: number;
  }): Result<{
    readonly from: Uint8Array;
    readonly id: Uint8Array;
    readonly kind: string;
    readonly at: number;
    readonly exp: number;
    readonly body: Uint8Array;
    readonly item: Uint8Array;
  }> {
    const args = {
      chain: chainOf(this, input.chain),
      envelope: input.envelope,
      from: input.from,
      newest: input.newest,
      earlier: input.earlier?.card ?? null,
      learned: input.earlier?.learned ?? null,
      floor: input.floor,
      stored: input.stored,
      now: input.now,
    };
    return result(callOn(this, "activation.open_peer_item", args), (results) => ({
      from: bytes(results.from),
      id: bytes(results.id),
      kind: text(results.kind),
      at: number(results.at),
      exp: number(results.exp),
      body: bytes(results.body),
      item: bytes(results.item),
    }));
  }

  /** Re-wraps an authenticated envelope it can open into the scope's current epoch (backend API spec, rules 34 and 53); null when it is there
   * already. An unauthenticated one is `not_authenticated`: your Sylo re-wraps only what it reads. */
  rewrap(input: { readonly chain: BundleChain; readonly scope: string; readonly ctx: Context; readonly envelope: Uint8Array; readonly now: number }): Result<{
    readonly envelope: Uint8Array | null;
  }> {
    const args = { chain: chainOf(this, input.chain), scope: input.scope, ctx: copied(input.ctx), envelope: input.envelope, now: input.now };
    return result(callOn(this, "activation.rewrap", args), (results) => ({ envelope: orNull(results.envelope, bytes) }));
  }

  /** Wraps one backup's content key again to the box's restore key (crypto objects spec, rule 235), with the `workspace` secret its header
   * names, which only a live intent gives: `backup` is the id this Sylo's own record of the newest backup names, never the store's or the
   * box's word; `to` is the restore key's KEM and public key, as `createRestoreKey` gave them in the box. The content key never leaves the
   * core. Refuses the header's codes, `wrong_backup`, `wrong_recipient` (also when no live intent holds the secret: a restore waits for a
   * device), `wrong_context`, `open_failed`, then `unknown_kem` and `invalid_key` for the restore key. */
  rewrapBackup(input: {
    readonly chain: BundleChain;
    readonly header: Uint8Array;
    readonly backup: Uint8Array;
    readonly to: { readonly kem: number; readonly pk: Uint8Array };
    readonly now: number;
  }): Result<{ readonly header: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), header: input.header, backup: input.backup, toKem: input.to.kem, toPk: input.to.pk, now: input.now };
    return result(callOn(this, "activation.rewrap_backup", args), (results) => ({ header: bytes(results.header) }));
  }

  /** Cuts a call's recording part that is too long for one call of the core into another part of the same call (crypto objects spec, rule 173):
   * opens up to `most` of its segments with the `conversation` secret its header names, which only a live intent gives, and seals each at once
   * in a new part, to the scope's current epoch. The audio never leaves the core. `part` is the id this Sylo's own record names; `head` the
   * part's first 4096 bytes, or all of a shorter one; `data` its bytes from the cut on, the header included when `first` is 0; `first` the
   * index of the first segment there. Gives the new part's id and bytes, its audio's length, its segments, and how much of `data` they took. */
  cutRecordingPart(input: {
    readonly chain: BundleChain;
    readonly call: string;
    readonly part: Uint8Array;
    readonly head: Uint8Array;
    readonly data: Uint8Array;
    readonly first: number;
    readonly most: number;
    readonly now: number;
  }): Result<CutPart> {
    const { call, part, head, data, first, most, now } = input;
    const args = { chain: chainOf(this, input.chain), call, part, head, data, first, most, now };
    return result(callOn(this, "activation.cut_part", args), (results) => ({
      part: bytes(results.part),
      bytes: bytes(results.bytes),
      audio: number(results.audio),
      segments: number(results.segments),
      used: number(results.used),
    }));
  }

  /** Seals what waits again, authenticated (backend API spec, rule 34): opens an envelope `BundleChain.sealToCurrent` sealed while no key was
   * held, with the held secret of its epoch, and seals its plaintext authenticated to the scope's current epoch, never handing the plaintext
   * out. Read the result with `open`, as any record. Pass only what this object recorded in its own storage: nothing here tells it from an
   * envelope anyone holding the bundle sealed. An authenticated envelope throws. */
  sealWaiting(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly envelope: Uint8Array;
    readonly now: number;
  }): Result<{
    readonly envelope: Uint8Array;
  }> {
    const args = { chain: chainOf(this, input.chain), scope: input.scope, ctx: copied(input.ctx), envelope: input.envelope, now: input.now };
    return result(sealOn(this, "activation.seal_waiting", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** The scope epochs held. */
  scopes(): readonly ScopeEpoch[] {
    return scopeList(mustOn(this, "activation.scopes", {}).scopes);
  }

  /** Drops the keys an intent gave (a cancel), with what its sub-intents and renewals gave; a key another source also gave stays. */
  dropIntent(intent: Uint8Array): void {
    mustOn(this, "activation.drop_intent", { intent });
  }

  /** Drops the keys a routine's intents gave, as a cancel naming the routine stops it (rule 98). */
  dropRoutine(routine: string): void {
    mustOn(this, "activation.drop_routine", { routine });
  }

  /** Drops the keys a task's intents gave, as a cancel naming the task stops it (rule 98). */
  dropTask(task: string): void {
    mustOn(this, "activation.drop_task", { task });
  }

  /** Forgets every source no longer live at `now` (its intent expired, or its signing key gone from the chain's last head), and every secret
   * whose epoch that head no longer lists or that no live source holds (crypto objects spec, rule 52). Reads and writes skip them anyway. */
  forget(input: { readonly chain: BundleChain; readonly now: number }): void {
    mustOn(this, "activation.forget", { chain: chainOf(this, input.chain), now: input.now });
  }

  /** Drops every released key, keeping the activation's own: what the idle tail drops. */
  dropKeys(): void {
    mustOn(this, "activation.drop_keys", {});
  }
}

/** A dev device: the terminal client's or a test's software keys, from a file, which production refuses (crypto objects spec, rule 63). */
/** The head adding the vault to an account made before it (crypto objects spec, rule 119), signed by a device of `family`. */
function vaultHeadOn(
  held: Held,
  family: "dev" | "device",
  input: { readonly chain: BundleChain; readonly from: number; readonly at: number },
): Result<{
  readonly head: Uint8Array;
}> {
  const args = { chain: chainOf(held, input.chain), from: input.from, at: input.at };
  return result(callOn(held, `${family}.sign_vault_head`, args), (results) => ({ head: bytes(results.head) }));
}

/**
 * The head that drops every web entry past its `until` at `at`, or whose id is in `retired`, with rule 257's new epochs and no device-change
 * statement (crypto objects spec, rule 251's last sentence), signed with the identity key and checked to extend the chain; `null` when no entry
 * lapsed, which signs nothing.
 */
function lapsedHeadOn(
  held: Held,
  family: "dev" | "device",
  input: { readonly chain: BundleChain; readonly retired: readonly Uint8Array[]; readonly at: number },
): Result<{ readonly head: Uint8Array | null }> {
  const args = { chain: chainOf(held, input.chain), retired: [...input.retired], at: input.at };
  return result(callOn(held, `${family}.sign_lapsed_head`, args), (results) => ({ head: results.head === null ? null : bytes(results.head) }));
}

/** What a vault record's version is sealed as, and the item itself (rules 121 and 122). */
export interface VaultSealInput {
  readonly chain: BundleChain;
  /** The record's id; null for a new record, whose id the core makes from 16 random bytes. */
  readonly id: string | null;
  readonly version: number;
  readonly contents: VaultItemContents;
  /** The device's clock: the item's `at`, and the time the current `vault` epoch is found at. */
  readonly now: number;
}

/** A vault record's version the backend served, and the highest version of it the device met (null for none), to open (rule 123). */
export interface VaultOpenInput {
  readonly chain: BundleChain;
  readonly kind: "login" | "never-fill" | "lock";
  readonly id: string;
  readonly version: number;
  readonly seen: number | null;
  readonly envelope: Uint8Array;
}

function sealVaultItemOn(held: Held, family: "dev" | "device", input: VaultSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
  const contents = required(input, "contents", "a vault item's contents");
  const args = {
    chain: chainOf(held, input.chain),
    kind: contents.kind,
    id: input.id,
    version: input.version,
    contents: vaultContents(contents),
    now: input.now,
  };
  return result(callOn(held, `${family}.seal_vault_item`, args), (results) => ({ envelope: bytes(results.envelope), id: text(results.id) }));
}

function openVaultItemOn(held: Held, family: "dev" | "device", input: VaultOpenInput): Result<{ readonly item: VaultItem }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = { chain: chainOf(held, input.chain), kind: input.kind, id: input.id, version: input.version, seen, envelope: input.envelope };
  return result(callOn(held, `${family}.open_vault_item`, args), (results) => ({ item: vaultItem(results.item) }));
}

function openVaultLabelsOn(held: Held, family: "dev" | "device", input: VaultOpenInput): Result<{ readonly labels: VaultLabels }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = { chain: chainOf(held, input.chain), kind: input.kind, id: input.id, version: input.version, seen, envelope: input.envelope };
  return result(callOn(held, `${family}.open_login_labels`, args), (results) => ({ labels: vaultLabels(results.labels) }));
}

/** A saved login's record, and the sign-in request a device answers with it (rules 126, 127 and 143). */
export interface VaultFillInput {
  readonly chain: BundleChain;
  /** The login's record: its id, the version the backend served, the highest version of it the device met (null for none), the envelope. */
  readonly id: string;
  readonly version: number;
  readonly seen: number | null;
  readonly envelope: Uint8Array;
  /** The request's fill key, its run and its fill (16 bytes), the kind of field, the field's frame origin and the top-level page's. */
  readonly key: Uint8Array;
  readonly run: string;
  readonly fill: Uint8Array;
  readonly field: FillField;
  readonly origin: string;
  readonly top: string;
  /** Until when the filler may use the fill: after `now`, the device's clock, by at most 10 minutes. */
  readonly exp: number;
  readonly now: number;
}

function sealVaultFillOn(held: Held, family: "dev" | "device", input: VaultFillInput): Result<{ readonly sealed: Uint8Array }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = {
    chain: chainOf(held, input.chain),
    id: input.id,
    version: input.version,
    seen,
    envelope: input.envelope,
    key: input.key,
    run: input.run,
    fill: input.fill,
    field: input.field,
    origin: input.origin,
    top: input.top,
    exp: input.exp,
    now: input.now,
  };
  return result(callOn(held, `${family}.seal_vault_fill`, args), (results) => ({ sealed: bytes(results.sealed) }));
}

/** An export file to import (crypto objects spec, rule 194): its bytes, within `maxCallBytes`, or on a phone the path of the file the person
 * picked, which the core reads itself so none of its passwords passes through JavaScript. */
export type ExportFile = { readonly bytes: Uint8Array } | { readonly path: string };

/** A login the vault holds, as an import checks a row against it (rule 192, step 6): one of its origins, its username (null for none), whether it
 * holds a password (its labels' `has_password`) and its record as the backend served it, which the core opens to compare a row with the login by
 * value, and which a password the file gives a login that holds none is written to as its next version (rule 194). The record is null only where
 * the login holds a password and the caller has not got it, and a row is then never taken to be that login's duplicate. */
export interface HeldLogin {
  readonly origin: string;
  readonly username: string | null;
  readonly hasPassword: boolean;
  readonly record: { readonly id: string; readonly version: number; readonly seen: number | null; readonly envelope: Uint8Array } | null;
}

/** An import (rules 190 to 194): the file, the logins the vault holds, the hosts never filled (the fixed list and the person's own), and the
 * device's clock, the records' `at`. */
export interface ImportInput {
  readonly chain: BundleChain;
  readonly file: ExportFile;
  /** The logins the vault holds, each with its record, in this call; or, for a vault too large for one call, the `HeldLogins` they were held in
   * a few at a time (`holdLogins`), which an import compares rows with and consumes: they are gone after it, whatever it gives. */
  readonly held: readonly HeldLogin[] | HeldLogins;
  readonly neverFill: readonly string[];
  readonly now: number;
}

/** What an import kept and left out (rule 193): logins and seeds kept, rows that aren't a login, aren't a website's, can't be read, are for a
 * site never filled or are held already, keys that didn't read, passwords given to held logins that had none, and how many logins kept have
 * no password. */
export interface ImportCounts {
  readonly logins: number;
  readonly codes: number;
  readonly other: number;
  readonly notWebsite: number;
  readonly unreadable: number;
  readonly neverFill: number;
  readonly duplicate: number;
  readonly codesUnreadable: number;
  readonly restored: number;
  readonly noPassword: number;
  readonly codesSkipped: number;
  /** Logins kept besides another for the same site and username whose password differs, which the vault or an earlier row holds. */
  readonly secondPassword: number;
  /** Logins kept besides a stored login for the same site and username with the same password (or none) and another note. */
  readonly secondNote: number;
  readonly fields: number;
  /** Held logins left out because their record could not be read: not compared with, never written to. */
  readonly heldUnreadable: number;
  /** Rows that added a password, a note or a title to a login an earlier row of the file made, which holds it now (spec 1.58). */
  readonly merged: number;
  /** Rows that repeat a login an earlier row of the file made (or gave a held login its password) and add nothing to it: the file's own repeats,
   * where `duplicate` is the logins the vault held before the import (spec 1.59). */
  readonly repeated: number;
  /** Rows of the file after its header: `logins`, `restored`, `duplicate`, `repeated`, `merged`, `other`, `notWebsite`, `unreadable` and `neverFill` add up to it (spec 1.59). */
  readonly rows: number;
}

/** A vault record an import wrote (rule 194): its kind, its id, its version and the version's envelope, to store as any vault record. A new
 * record is at version 1; a held login given a password is its next version. */
export interface ImportedRecord {
  readonly kind: "login" | "otp";
  readonly id: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

/** The logins the vault holds as a call names them: each with its record, which the core opens to compare a row with the login by value. */
function heldArguments(logins: readonly HeldLogin[]): TapeMap[] {
  return logins.map((login) => ({
    origin: login.origin,
    username: login.username,
    hasPassword: login.hasPassword,
    ...(login.record === null ? {} : { id: login.record.id, version: login.record.version, seen: login.record.seen, envelope: login.record.envelope }),
  }));
}

/** What `holdLogins` takes: the chain with the vault, some of the logins it holds, the `HeldLogins` to add them to (none for the first call), and
 * the device's clock, which the core's bound on how long they are held counts from. */
export interface HoldInput {
  readonly chain: BundleChain;
  readonly held: readonly HeldLogin[];
  readonly into?: HeldLogins;
  readonly now: number;
}

/** What `holdLogins` gives: what the logins are held in, how many entries it holds now (a login of several origins is several), and how many
 * records it has left out as unreadable (counted once each, whichever call their entries came in). */
export interface HeldCounts {
  readonly stage: HeldLogins;
  readonly held: number;
  readonly unreadable: number;
}

function holdLoginsOn(held: Held, family: "dev" | "device", input: HoldInput): Result<HeldCounts> {
  const link = linkOf(held);
  const into = own(input, "into");
  const args = {
    chain: chainOf(held, input.chain),
    held: heldArguments(required(input, "held", "the logins to hold")),
    now: input.now,
    ...(into === undefined ? {} : { stage: handleOf(into, link) }),
  };
  const outcome = callOn(held, `${family}.import_hold`, args);
  if (!outcome.ok && into !== undefined) {
    // A refused call ends the set it named, wiped.
    consumedBy(into);
  }
  return result(outcome, (results) => ({
    // The first call makes the stage; each later call gives back the handle it was given.
    stage: into ?? new HeldLogins(link, number(results.stage)),
    held: number(results.held),
    unreadable: number(results.unreadable),
  }));
}

/** The most of a held-records operation's entries one hold call takes: half the call cap, so the rest of what a call carries has room. */
function holdBudget(link: Link): number {
  return Math.max(1, Math.floor(link.callBytes / 2));
}

/** A record or a blob of a hand-off, as `verifyHandoff` holds it. */
type HandedItem = { readonly record: Handoff["records"][number] } | { readonly blob: Handoff["blobs"][number] };

interface HeldHandoffCounts {
  readonly stage: HeldHandoff;
  readonly held: number;
}

/** What a hand-off's record or blob takes of a call: its envelope and the text around it, with room for the tape's own framing. */
function handedBytes(item: HandedItem): number {
  if ("record" in item) {
    return item.record.envelope.length + 4 * (item.record.scope.length + item.record.kind.length + item.record.id.length) + 128;
  }
  return item.blob.digest.length + 4 * (item.blob.id.length + item.blob.scope.length) + 128;
}

/** What a held login takes of a call: its record and the text around it, with room for the tape's own framing. */
function heldBytes(login: HeldLogin): number {
  const chars = login.origin.length + (login.username?.length ?? 0) + (login.record?.id.length ?? 0);
  return (login.record?.envelope.length ?? 0) + 4 * chars + 128;
}

/**
 * The one way every operation on more records than one call carries (crypto objects spec, rule 194) gets them into the core: `items` are held
 * in as many `hold` calls as their `weight`s take, each within half the call cap whatever the number of items, into one set the core keeps
 * behind a handle, which the operation then names and consumes. At least one call is made, even for no item. The set is ended when something
 * refuses or throws, and the refusal given; the caller ends it when its operation is done.
 */
function holdInChunks<Item, Counts extends { readonly stage: Held }>(
  link: Link,
  items: readonly Item[],
  weight: (item: Item) => number,
  hold: (chunk: readonly Item[], into: Counts["stage"] | undefined) => Result<Counts>,
): Result<Counts> {
  const budget = holdBudget(link);
  let into: Counts["stage"] | undefined;
  let done: Result<Counts> | undefined;
  for (let from = 0; done === undefined || from < items.length; ) {
    const to = chunkEnd(items, from, budget, weight);
    try {
      done = hold(items.slice(from, to), into);
    } catch (error) {
      endIf(into);
      throw error;
    }
    if (!done.ok) {
      endIf(into);
      return done;
    }
    into = done.stage;
    from = to;
  }
  if (done === undefined) {
    throw new SyloCryptoError("a held-records operation holds its records before it runs: no call was made");
  }
  return done;
}

/** Where the chunk of `items` that starts at `from` ends: at least one item a call, so one that doesn't fit by itself is refused as a call too
 * long, as any call is; otherwise as many as take `budget`. */
function chunkEnd<Item>(items: readonly Item[], from: number, budget: number, weight: (item: Item) => number): number {
  let to = from;
  let used = 0;
  while (to < items.length && (to === from || used + weight(items[to] as Item) <= budget)) {
    used += weight(items[to] as Item);
    to += 1;
  }
  return to;
}

function endIf(set: Held | undefined): void {
  if (set !== undefined) {
    endSet(set);
  }
}

/** The vault's logins held in the instance, in as many calls as their records take, each within half the call cap whatever the vault's size:
 * what an import compares rows with, so it never carries the whole vault in one call (the call cap is the biggest single object's, 2 MiB, and
 * a vault of 3,300 logins is more). */
function holdAllOn(held: Held, family: "dev" | "device", chain: BundleChain, logins: readonly HeldLogin[], now: number): Result<HeldCounts> {
  return holdInChunks(linkOf(held), logins, heldBytes, (chunk, into) =>
    holdLoginsOn(held, family, { chain, held: chunk, now, ...(into === undefined ? {} : { into }) }),
  );
}

function importLoginsOn(
  held: Held,
  family: "dev" | "device",
  input: ImportInput,
): Result<{ readonly records: readonly ImportedRecord[]; readonly counts: ImportCounts }> {
  const given = required(input, "held", "the logins the vault holds");
  if (!(given instanceof HeldLogins) && given.length > 0) {
    // Held in calls of their own, then imported by name, which consumes them: the vault's size never decides what one call carries.
    const stage = holdAllOn(held, family, input.chain, given, input.now);
    if (!stage.ok) {
      return stage;
    }
    return importLoginsOn(held, family, { ...input, held: stage.stage });
  }
  if (given instanceof HeldLogins) {
    // The import consumes the stage it names, whatever comes of it; this drops what is left if the call never reached the core.
    try {
      return importCall(held, family, input, given);
    } finally {
      endSet(given);
    }
  }
  return importCall(held, family, input, null);
}

function importCall(
  held: Held,
  family: "dev" | "device",
  input: ImportInput,
  stage: HeldLogins | null,
): Result<{ readonly records: readonly ImportedRecord[]; readonly counts: ImportCounts }> {
  const file = required(input, "file", "the export file: its bytes, or on a phone its path");
  const link = linkOf(held);
  // No logins held, or the stage they were held in, which the core compares rows with and consumes.
  const names = stage === null ? { held: [] } : { stage: handleOf(stage, link) };
  const args = { chain: chainOf(held, input.chain), ...names, neverFill: [...input.neverFill], now: input.now };
  const operation = `${family}.import_logins`;
  const outcome =
    "path" in file ? link.importFile(operation, { ...args, handle: handleOf(held, link) }, file.path) : callOn(held, operation, { ...args, file: file.bytes });
  if (stage !== null) {
    // The call reached the core, which took the stage first and ended it whatever the call gave.
    consumedBy(stage);
  }
  return result(outcome, (results) => {
    const counts = map(results.counts);
    return {
      records: list(results.records).map((value) => {
        const record = map(value);
        const kind = text(record.kind);
        if (kind !== "login" && kind !== "otp") {
          throw new SyloCryptoError("the core gave a record of a kind an import doesn't write");
        }
        return { kind, id: text(record.id), version: number(record.version), envelope: bytes(record.envelope) };
      }),
      counts: {
        logins: number(counts.logins),
        codes: number(counts.codes),
        other: number(counts.other),
        notWebsite: number(counts.not_website),
        unreadable: number(counts.unreadable),
        neverFill: number(counts.never_fill),
        duplicate: number(counts.duplicate),
        codesUnreadable: number(counts.codes_unreadable),
        restored: number(counts.restored),
        noPassword: number(counts.no_password),
        codesSkipped: number(counts.codes_skipped),
        secondPassword: number(counts.second_password),
        secondNote: number(counts.second_note),
        fields: number(counts.fields),
        heldUnreadable: number(counts.held_unreadable),
        merged: number(counts.merged),
        repeated: number(counts.repeated),
        rows: number(counts.rows),
      },
    };
  });
}

function sealLoginFillOn(held: Held, family: "dev" | "device", input: VaultFillInput): Result<{ readonly sealed: Uint8Array }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = {
    chain: chainOf(held, input.chain),
    id: input.id,
    version: input.version,
    seen,
    envelope: input.envelope,
    key: input.key,
    run: input.run,
    fill: input.fill,
    field: input.field,
    origin: input.origin,
    top: input.top,
    exp: input.exp,
    now: input.now,
  };
  return result(callOn(held, `${family}.seal_login_fill`, args), (results) => ({ sealed: bytes(results.sealed) }));
}

/** A saved login to make a pod copy of (rule 300): the login's record (its id, the version the backend served, the highest version of it the device met
 * or null, the envelope), the hosts of the person's own never-fill items, and the device's clock. */
export interface PodLoginInput {
  readonly chain: BundleChain;
  readonly id: string;
  readonly version: number;
  readonly seen: number | null;
  readonly envelope: Uint8Array;
  readonly neverFill: readonly string[];
  readonly at: number;
}

function sealPodLoginOn(
  held: Held,
  family: "dev" | "device",
  input: PodLoginInput,
): Result<{ readonly sealed: Uint8Array; readonly domains: readonly string[] }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = {
    chain: chainOf(held, input.chain),
    id: input.id,
    version: input.version,
    seen,
    envelope: input.envelope,
    never: [...input.neverFill],
    at: input.at,
  };
  return result(callOn(held, `${family}.seal_pod_login`, args), (results) => ({ sealed: bytes(results.sealed), domains: list(results.domains).map(text) }));
}

/** A pod copy your Sylo made, to adopt into the Vault (rule 362): its item, the version it is stored as (1), its seal, and the device's clock. */
export interface AdoptPodLoginInput {
  readonly chain: BundleChain;
  readonly item: string;
  readonly version: number;
  readonly sealed: Uint8Array;
  readonly now: number;
}

function adoptPodLoginOn(held: Held, family: "dev" | "device", input: AdoptPodLoginInput): Result<{ readonly envelope: Uint8Array }> {
  const args = { chain: chainOf(held, input.chain), item: input.item, version: input.version, sealed: input.sealed, now: input.now };
  return result(callOn(held, `${family}.adopt_pod_login`, args), (results) => ({ envelope: bytes(results.envelope) }));
}

/** A seed to seal from a key URI or typed key (rules 174 and 175): the record's id (null for a new one, whose id the core makes), its
 * version, the text the person scanned or typed, their choices, and the device's clock. */
export interface SeedSealInput {
  readonly chain: BundleChain;
  readonly id: string | null;
  readonly version: number;
  readonly text: string;
  readonly choices: SeedChoices;
  readonly now: number;
}

/** A seed's record the backend served, and the highest version of it the device met (null for none). */
export interface SeedOpenInput {
  readonly chain: BundleChain;
  readonly id: string;
  readonly version: number;
  readonly seen: number | null;
  readonly envelope: Uint8Array;
}

/** A seed's record, and the code's sign-in request a device answers from it (rules 177 and 178). `now` is the device's own clock, the one
 * its platform keeps by the network, never a time the request, your Sylo, the box or a page gave. */
export interface SeedFillInput extends SeedOpenInput {
  readonly key: Uint8Array;
  readonly run: string;
  readonly fill: Uint8Array;
  readonly field: FillField;
  readonly origin: string;
  readonly top: string;
  readonly now: number;
}

/** A seed's record and the device's own clock, to show its current code on the person's screen (rule 229). `now` is the clock the platform
 * keeps by the network, never a time a page, your Sylo or the box gave. */
export interface SeedShowInput extends SeedOpenInput {
  readonly now: number;
}

/** A seed's current code as the person's screen shows it (rule 229): `code`, exactly `digits` ASCII digits, valid until `ends` (a time in
 * milliseconds), and the seed's `digits` and `period` in seconds. Nothing else of the seed. */
export interface ShownSeedCode {
  readonly code: string;
  readonly ends: number;
  readonly digits: number;
  readonly period: number;
}

/** A login's or seed's record and the origin the person said yes to (rule 182): that origin alone, or every origin of its registrable
 * domain. `now` is the device's clock: the next version's `at`. */
export interface AllowOriginInput {
  readonly chain: BundleChain;
  readonly kind: "login" | "otp";
  readonly id: string;
  readonly version: number;
  readonly seen: number | null;
  readonly envelope: Uint8Array;
  readonly origin: string;
  readonly scope: "origin" | "site";
  readonly now: number;
}

function sealOtpOn(held: Held, family: "dev" | "device", input: SeedSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
  const choices = required(input, "choices", "the person's choices for the seed");
  const args = { chain: chainOf(held, input.chain), id: input.id, version: input.version, text: input.text, contents: seedChoices(choices), now: input.now };
  return result(sealOn(held, `${family}.seal_otp`, args), (results) => ({ envelope: bytes(results.envelope), id: text(results.id) }));
}

function openOtpLabelsOn(held: Held, family: "dev" | "device", input: SeedOpenInput): Result<{ readonly labels: SeedLabels }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = { chain: chainOf(held, input.chain), id: input.id, version: input.version, seen, envelope: input.envelope };
  return result(callOn(held, `${family}.open_otp_labels`, args), (results) => ({ labels: seedLabels(results.labels) }));
}

function sealOtpFillOn(held: Held, family: "dev" | "device", input: SeedFillInput): Result<{ readonly sealed: Uint8Array }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = {
    chain: chainOf(held, input.chain),
    id: input.id,
    version: input.version,
    seen,
    envelope: input.envelope,
    key: input.key,
    run: input.run,
    fill: input.fill,
    field: input.field,
    origin: input.origin,
    top: input.top,
    now: input.now,
  };
  return result(callOn(held, `${family}.seal_otp_fill`, args), (results) => ({ sealed: bytes(results.sealed) }));
}

function showOtpCodeOn(held: Held, family: "dev" | "device", input: SeedShowInput): Result<ShownSeedCode> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = { chain: chainOf(held, input.chain), id: input.id, version: input.version, seen, envelope: input.envelope, now: input.now };
  return result(callOn(held, `${family}.show_otp_code`, args), (results) => ({
    code: text(results.code),
    ends: number(results.ends),
    digits: number(results.digits),
    period: number(results.period),
  }));
}

function allowOriginOn(held: Held, family: "dev" | "device", input: AllowOriginInput): Result<{ readonly envelope: Uint8Array; readonly version: number }> {
  const seen = required(input, "seen", "the highest version of the record the device met, or null");
  const args = {
    chain: chainOf(held, input.chain),
    kind: input.kind,
    id: input.id,
    version: input.version,
    seen,
    envelope: input.envelope,
    origin: input.origin,
    scope: input.scope,
    now: input.now,
  };
  return result(callOn(held, `${family}.allow_origin`, args), (results) => ({ envelope: bytes(results.envelope), version: number(results.version) }));
}

export class DevDevice extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "dev");
    Object.seal(this);
  }

  /** The device's file: its ARK and keys in the clear. Whoever reads the file holds the account. */
  export(): Uint8Array {
    return bytes(mustOn(this, "dev.export", {}).file);
  }

  /** The device's id, the identity public key and the device's own keys, with their key ids. */
  info(): {
    readonly id: Uint8Array;
    readonly identity: Uint8Array;
    readonly identityKid: Uint8Array;
    readonly background: { readonly pk: Uint8Array; readonly kid: Uint8Array };
    readonly passcode: { readonly pk: Uint8Array; readonly kid: Uint8Array };
  } {
    const results = mustOn(this, "dev.info", {});
    const key = (value: TapeValue | undefined) => ({ pk: bytes(map(value).pk), kid: bytes(map(value).kid) });
    return {
      id: bytes(results.id),
      identity: bytes(results.identity),
      identityKid: bytes(results.identityKid),
      background: key(results.background),
      passcode: key(results.passcode),
    };
  }

  /** The account's genesis head: the identity key, this device alone, and an epoch of each scope given (in scope order). */
  genesis(input: {
    readonly at: number;
    readonly epochs: readonly { readonly scope: string; readonly epoch: number; readonly from: number }[];
  }): Result<{ readonly head: Uint8Array }> {
    return result(callOn(this, "dev.genesis", { at: input.at, epochs: input.epochs.map(epochPlan) }), (results) => ({
      head: bytes(results.head),
    }));
  }

  /** An epoch entry for a later head this device signs. */
  epochEntry(epoch: { readonly scope: string; readonly epoch: number; readonly from: number }): TapeMap {
    return map(mustOn(this, "dev.epoch_entry", epochPlan(epoch)).entry);
  }

  /** This device's entry for a later head. */
  deviceEntry(): TapeMap {
    return map(mustOn(this, "dev.device_entry", {}).entry);
  }

  /** A head of the members given, signed with the identity key; refused as rule 48 refuses it. Throws for members that list an epoch of
   * `vault` without the vault's security version in `ext.vault` (rule 141), which would end the account's vault on every device. */
  signHead(members: TapeMap): Result<{ readonly head: Uint8Array }> {
    return result(callOn(this, "dev.sign_head", { members }), (results) => ({ head: bytes(results.head) }));
  }

  /** The head a device-change statement asks for after the chain's last (rules 111 and 114), carrying it, signed with the identity key and
   * checked to extend the chain; `entry` is the device it adds. */
  signChangeHead(input: {
    readonly chain: BundleChain;
    readonly statement: Uint8Array;
    readonly entry?: TapeMap;
    readonly homing?: Uint8Array;
    readonly at: number;
  }): Result<{
    readonly head: Uint8Array;
  }> {
    const args = {
      chain: chainOf(this, input.chain),
      statement: input.statement,
      entry: own(input, "entry") ?? null,
      homing: own(input, "homing") ?? null,
      at: input.at,
    };
    return result(callOn(this, "dev.sign_change_head", args), (results) => ({ head: bytes(results.head) }));
  }

  /** An object this device signs with its key of `role`; `v`, `type`, `by` and, where it has one, a random `nonce` are filled in. */
  sign(
    type: DeviceSigned,
    members: TapeMap,
    role: "background" | "passcode",
    options: { readonly proven?: ProvenActivation } = {},
  ): Result<{ readonly signed: Uint8Array }> {
    const args = { type, members, role, ...provenArgument(this, own(options, "proven")) };
    return result(callOn(this, "dev.sign", args), (results) => ({ signed: bytes(results.signed) }));
  }

  /** A pin reset's cancel, signed with the identity key (rule 97). */
  signCancelWithIdentity(members: TapeMap): Result<{ readonly signed: Uint8Array }> {
    return result(callOn(this, "dev.sign_cancel_identity", { members }), (results) => ({ signed: bytes(results.signed) }));
  }

  /** An intent's keys, sealed to the activation key object it names (rule 74): the session frame's `sealedKeys`. On a device of an instance with a
   * server, only for its own account; on a marked one (rule 369), only to a proven activation, given as `proven` (`unproven_activation`). */
  sealIntentKeys(input: IntentKeysTo & { readonly intent: Uint8Array }): Result<{ readonly sealed: Uint8Array }> {
    return result(callOn(this, "dev.seal_intent_keys", intentKeysArguments(this, input)), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** A scope wrap for the web entry `web` of `chain`'s last head (crypto objects spec, rule 256): the secret of `scope`'s epoch `epoch`, derived
   * here and sealed to the entry's recipient as that head lists it, never one a caller names. `wrong_device` for an entry the head doesn't list as a
   * web entry, `scope_not_granted` for a scope a web device may not hold or an epoch the head doesn't list. */
  sealScopeWrap(input: {
    readonly chain: BundleChain;
    readonly web: Uint8Array;
    readonly scope: string;
    readonly epoch: number;
  }): Result<{ readonly envelope: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), web: input.web, scope: input.scope, epoch: input.epoch };
    return result(callOn(this, "dev.seal_scope_wrap", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** Opens an envelope of `scope` as a device reads one in use (backend API spec, rule 32). */
  open(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly envelope: Uint8Array;
    readonly authenticated: boolean;
  }): Result<Opened> {
    const args = {
      chain: chainOf(this, input.chain),
      scope: input.scope,
      ctx: copied(input.ctx),
      envelope: input.envelope,
      authenticated: input.authenticated,
    };
    return result(callOn(this, "dev.open", args), (results) => ({ plaintext: bytes(results.plaintext), authenticated: results.authenticated === true }));
  }

  /** Seals authenticated to the scope's current epoch at `now`, as a device writes a record or blob. */
  seal(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly plaintext: Uint8Array;
    readonly now: number;
  }): Result<{ readonly envelope: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), scope: input.scope, ctx: copied(input.ctx), plaintext: input.plaintext, now: input.now };
    return result(sealOn(this, "dev.seal", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** New recovery words and the ARK wrap they open (rules 30 and 89). The words are a secret: show them once, then drop them. A string can't be
   * wiped: its copies stay in the JavaScript heap until the engine reuses that memory. */
  recovery(chain: BundleChain): { readonly words: string; readonly wrap: Uint8Array } {
    const results = mustOn(this, "dev.recovery", { chain: chainOf(this, chain) });
    return { words: text(results.words), wrap: bytes(results.wrap) };
  }

  /** A deposit (rule 83): the scope secrets a routine, task or renewal intent names, sealed to the key-release Worker's recipient key. */
  deposit(input: { readonly keyreleasePk: Uint8Array; readonly intent: Uint8Array }): Result<{ readonly deposit: Uint8Array }> {
    const args = { keyreleasePk: input.keyreleasePk, intent: input.intent };
    return result(callOn(this, "dev.deposit", args), (results) => ({ deposit: bytes(results.deposit) }));
  }

  /** The head that takes the Sylo in (`home` the device) or brings it back (`home` null), with the home statement a presence key signed
   * (crypto objects spec, rules 265 to 267): the last head's devices and epochs, signed with the identity key and checked to extend the chain. */
  signHomeHead(input: { readonly chain: BundleChain; readonly statement: Uint8Array; readonly home: Uint8Array | null; readonly at: number }): Result<{
    readonly head: Uint8Array;
  }> {
    const args = {
      chain: chainOf(this, input.chain),
      statement: input.statement,
      home: required(input, "home", "home is the device the head names, or null to bring the Sylo back: every caller says which"),
      at: input.at,
    };
    return result(callOn(this, "dev.sign_home_head", args), (results) => ({ head: bytes(results.head) }));
  }

  /** The scope epochs a home's release gives for an intent (key release spec, rule 62's step 8): those the chain's last head still lists, each
   * secret derived from the ARK and checked against it (`key_mismatch`); none when every epoch was dropped. */
  homeReleaseScopes(input: { readonly chain: BundleChain; readonly intent: Uint8Array }): Result<{ readonly scopes: readonly ScopeEpoch[] }> {
    const args = { chain: chainOf(this, input.chain), intent: input.intent };
    return result(callOn(this, "dev.home_release_scopes", args), (results) => ({ scopes: scopeList(results.scopes) }));
  }

  /** A home's release (crypto objects spec, rule 280): the scope secrets of `scopes`, derived from the ARK, sealed to the runtime's
   * activation key object with the context naming the home receipt the keeper signed. */
  sealHomeRelease(input: {
    readonly chain: BundleChain;
    readonly activationKey: Uint8Array;
    readonly receipt: Uint8Array;
    readonly scopes: readonly ScopeEpoch[];
  }): Result<{ readonly release: Uint8Array }> {
    const args = {
      chain: chainOf(this, input.chain),
      activationKey: input.activationKey,
      receipt: input.receipt,
      scopes: input.scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
    };
    return result(callOn(this, "dev.seal_home_release", args), (results) => ({ release: bytes(results.release) }));
  }

  /** The Unlock Log entry a device writes for an intent it signed (backend API spec, rules 67 and 75), carrying its log pin if it has one. */
  logEntry(input: { readonly chain: BundleChain; readonly intent: Uint8Array; readonly at: number; readonly now: number; readonly pin?: LogHead }): Result<{
    readonly envelope: Uint8Array;
  }> {
    const args = {
      chain: chainOf(this, input.chain),
      intent: input.intent,
      at: input.at,
      now: input.now,
      pin: logHeadArguments(own(input, "pin")),
    };
    return result(sealOn(this, "dev.log_entry", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** The head adding the vault to an account made before it (crypto objects spec, rule 119): the last head's members with an epoch of
   * `vault` current from `from` and the vault's security version, made at `at`, signed with the identity key and checked to extend the
   * chain. Throws for a chain that has the vault already. */
  signVaultHead(input: { readonly chain: BundleChain; readonly from: number; readonly at: number }): Result<{ readonly head: Uint8Array }> {
    return vaultHeadOn(this, "dev", input);
  }

  /** The head that drops each web entry past its `until` at `at`, or whose id is in `retired`, in a head of its own with rule 257's new epochs and
   * no device-change statement (crypto objects spec, rules 251 and 257): `null` when none lapsed. A device recovered with its words signs it too. */
  signLapsedHead(input: {
    readonly chain: BundleChain;
    readonly retired: readonly Uint8Array[];
    readonly at: number;
  }): Result<{ readonly head: Uint8Array | null }> {
    return lapsedHeadOn(this, "dev", input);
  }

  /** A version of a vault record (rules 121 and 122): the item, authenticated, to the current `vault` epoch, with the record's context;
   * `id` is the record's id, which the core makes when given null. Throws before the vault is added (`vaultSecurity` 0). */
  sealVaultItem(input: VaultSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
    return sealVaultItemOn(this, "dev", input);
  }

  /** Opens a version of a vault record the backend served for the record and version asked for (rule 123): `wrong_context` for one served
   * as another, `wrong_account`, `wrong_item`, and `stale_item` for a version older than `seen`. Throws before the vault is added. */
  openVaultItem(input: VaultOpenInput): Result<{ readonly item: VaultItem }> {
    return openVaultItemOn(this, "dev", input);
  }

  /** A vault record's labels alone (rule 142): opened and checked as `openVaultItem` opens it, with its refusals, and a login's password
   * and note wiped in the core, never handed over. What the vault's list and a sign-in card's saved logins are built from. */
  openVaultLabels(input: VaultOpenInput): Result<{ readonly labels: VaultLabels }> {
    return openVaultLabelsOn(this, "dev", input);
  }

  /** A call's recording part opened for playback (crypto objects spec, rule 173), with the secret of the epoch of `scope` the chain's last
   * head lists with the key id the part names (`wrong_recipient` for none), for the call it should be of (`wrong_context`); its segments in
   * order, each of this part (`wrong_part`) and in its place (`out_of_order`). No audio comes back from a part that fails. */
  openRecordingPart(input: RecordingPartInput): Result<OpenedPart> {
    return openPartOn(this, "dev", input);
  }

  /** A saved login sealed for one fill straight from its record (rule 143): the fill key checked for the request's run, a password's
   * field, an `exp` within 10 minutes of `now`, the record opened as a login, the request's origin among its origins, and the fill sealed
   * to the key. Gives the seal alone: nothing of the login leaves the core. `wrong_run`, `wrong_kind`, `invalid_object`, the record's
   * codes, `wrong_origin`. Throws before the vault is added. */
  sealVaultFill(input: VaultFillInput): Result<{ readonly sealed: Uint8Array }> {
    return sealVaultFillOn(this, "dev", input);
  }

  /** A saved login sealed for one fill with its allowance (rule 183): `sealVaultFill`'s checks and codes, but the request's origin may be
   * one the login's allowance takes in (`loginMatch`'s `site`) as well as one of its origins. What a device of this version seals with. */
  sealLoginFill(input: VaultFillInput): Result<{ readonly sealed: Uint8Array }> {
    return sealLoginFillOn(this, "dev", input);
  }

  /** A saved login's pod copy (rule 300), straight from its record: opened as a login, refused (`not_own`) unless it says `own` in its `ext.fills`,
   * made with the person's own never-fill hosts of its domains and sealed to the current `logins` epoch at `at`, so the password never leaves the
   * core. Gives the seal and the registrable domains the Durable Object files it under. Throws before the vault is added; `no_current_epoch`
   * before the bundle lists `logins`. */
  sealPodLogin(input: PodLoginInput): Result<{ readonly sealed: Uint8Array; readonly domains: readonly string[] }> {
    return sealPodLoginOn(this, "dev", input);
  }

  /** A pod copy your Sylo made, adopted into the Vault (rule 362): opened with the `logins` secret of the epoch its header names, authenticated, and
   * written as the vault record of a `login` at its `item` and version 1 with the copy's origins, username and password, `ext.fills` of `own` and
   * `ext.made` of `pod`, sealed to the current `vault` epoch at `now`. Gives the record's envelope alone: the password never leaves the core.
   * `not_made` for a copy a device made, `wrong_account`, `wrong_item`, `invalid_object`. Throws before the vault is added. */
  adoptPodLogin(input: AdoptPodLoginInput): Result<{ readonly envelope: Uint8Array }> {
    return adoptPodLoginOn(this, "dev", input);
  }

  /** A seed sealed from the key URI or key the person scanned or typed (rules 174 and 175), read in the core so its secret never reaches
   * JavaScript, with their choices; `id` null makes a new record's. `invalid_otp`, `unsupported_otp`, then `sealVaultItem`'s codes. Throws
   * before the vault is added. */
  sealOtp(input: SeedSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
    return sealOtpOn(this, "dev", input);
  }

  /** A seed's labels alone (rule 179), opened and checked as a vault record is (rule 123), its secret wiped in the core. No call gives a
   * sealed seed's secret back: `openVaultItem` refuses a seed's record. Throws before the vault is added. */
  openOtpLabels(input: SeedOpenInput): Result<{ readonly labels: SeedLabels }> {
    return openOtpLabelsOn(this, "dev", input);
  }

  /** A seed's code sealed for one fill straight from its record (rules 177 and 178): the fill key checked for the request's run, a code's
   * field, the record opened as a seed, the request's origin taken in by its origins or allowance, the code of the step holding `now`
   * typed until the end of the next, sealed to the key. Gives the seal alone. `wrong_run`, `wrong_kind`, the record's codes, `wrong_origin`. */
  sealOtpFill(input: SeedFillInput): Result<{ readonly sealed: Uint8Array }> {
    return sealOtpFillOn(this, "dev", input);
  }

  /** A seed's current code for the person's own screen (rule 229): the record opened as a seed inside the core, its code at `now` worked out
   * and given back with when its step ends and the seed's digits and step. The secret never leaves; the code is not sealed and goes nowhere
   * but to the caller, who has made the biometric check first. The record's codes (`stale_item`, `wrong_context`, ...). */
  showOtpCode(input: SeedShowInput): Result<ShownSeedCode> {
    return showOtpCodeOn(this, "dev", input);
  }

  /** A login or seed allowed on one more origin of its registrable domain, or all of them, at the person's yes (rule 182): its next version
   * sealed in one step, so its password or secret never leaves the core. `already_allowed` for an origin it takes in, `wrong_origin` for one
   * of another registrable domain, `invalid_object` for a seventeenth origin, then the record's codes. */
  allowOrigin(input: AllowOriginInput): Result<{ readonly envelope: Uint8Array; readonly version: number }> {
    return allowOriginOn(this, "dev", input);
  }

  /** Another password manager's export imported in one step (crypto objects spec, rules 190 to 194): read in the core (by its path on a
   * phone, which reads the file itself), each login and authenticator key sealed as a vault record of a new id, and only the records and
   * the counts given back. `too_large` over 5 MiB or 10000 records, `invalid_object` for a file that isn't an export. Throws before the vault
   * is added. */
  importLogins(input: ImportInput): Result<{ readonly records: readonly ImportedRecord[]; readonly counts: ImportCounts }> {
    return importLoginsOn(this, "dev", input);
  }

  /** Some of the vault's logins opened and kept in the instance for an import (crypto objects spec, rule 194): call it with as many as one call
   * takes, again with the `into` it gave, and then `importLogins` with it as `held`. A record that does not open, is another account than its
   * entry names or holds what its entry does not say is left out and counted. Throws before the vault is added. */
  holdLogins(input: HoldInput): Result<HeldCounts> {
    return holdLoginsOn(this, "dev", input);
  }

  /** The action object of a purchase from the card store (crypto objects spec, rule 154), made on the device from the payment request the
   * person approves and the card they picked (its vault record's id), with an `exp` no later than the request's: the card only as its
   * blinded reference. Gives the action and its id, which the approval names; a dev device signs none the handler takes (`wrong_device`). */
  cardAction(input: { readonly chain: BundleChain; readonly request: PaymentRequest; readonly card: string; readonly exp: number }): Result<{
    readonly action: Uint8Array;
    readonly id: Uint8Array;
  }> {
    return cardActionOn(this, "dev", input);
  }

  /** The action object of a sign-in with another company's account (crypto objects spec, rule 293), made on the device from the request the
   * person approves, with an `exp` no later than the request's. Gives the action and its id, which the approval names; the approval is the
   * device's `biometric` key's, `count` 1, lasting at most two minutes (rule 294). */
  ssoAction(input: { readonly chain: BundleChain; readonly request: SsoRequest; readonly exp: number }): Result<{
    readonly action: Uint8Array;
    readonly id: Uint8Array;
  }> {
    return ssoActionOn(this, "dev", input);
  }

  /** A version of a card's vault record (rules 148 and 149), sealed as a vault item of the kind `card`: `card_code` for one with a member
   * naming the card's code, `invalid_object` for a number without its Luhn check digit. Throws before the vault is added. */
  sealCard(input: CardSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
    return sealCardOn(this, "dev", input);
  }

  /** A card opened whole, for the person to see it on this device (rule 150), with `openVaultItem`'s refusals and `card_code`. */
  openCard(input: CardOpenInput): Result<{ readonly item: CardItem }> {
    return result(openCardOn(this, "dev", "open_vault_item", input), (results) => ({ item: cardItem(results.item) }));
  }

  /** A card's labels alone (rule 150), its number and address wiped in the core: what the card list and the payment card are built from. */
  openCardLabels(input: CardOpenInput): Result<{ readonly labels: CardLabels }> {
    return result(openCardOn(this, "dev", "open_vault_labels", input), (results) => ({ labels: cardLabels(results.labels) }));
  }
}

/** A platform device (crypto objects spec, rule 31): the account's ARK, the device's id and its keys' public halves in the core, and the keys
 * themselves in the platform's hardware. The core builds what each key signs (`prepare`), the platform signs it, and the core takes the
 * signature back, checks it under the key and finishes the object (`finish`). */
export class PlatformDevice extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "device");
    Object.seal(this);
  }

  /** The device's id, the identity public key, and its keys with their key ids. */
  info(): {
    readonly id: Uint8Array;
    readonly identity: Uint8Array;
    readonly identityKid: Uint8Array;
    readonly keys: readonly { readonly role: KeyRole; readonly pk: Uint8Array; readonly kid: Uint8Array }[];
    readonly marker: DeviceMarker | null;
  } {
    const results = mustOn(this, "device.info", {});
    const marked = orNull(results.marker, deviceMarker);
    return {
      id: bytes(results.id),
      identity: bytes(results.identity),
      identityKid: bytes(results.identityKid),
      keys: list(results.keys).map((value) => ({ role: keyRole(map(value).role), pk: bytes(map(value).pk), kid: bytes(map(value).kid) })),
      marker: marked,
    };
  }

  /** The account's genesis head: the identity key, this device alone, and an epoch of each scope given (in scope order). */
  genesis(input: {
    readonly at: number;
    readonly epochs: readonly { readonly scope: string; readonly epoch: number; readonly from: number }[];
  }): Result<{ readonly head: Uint8Array }> {
    return result(callOn(this, "device.genesis", { at: input.at, epochs: input.epochs.map(epochPlan) }), (results) => ({ head: bytes(results.head) }));
  }

  /** An epoch entry for a later head this device signs. */
  epochEntry(epoch: { readonly scope: string; readonly epoch: number; readonly from: number }): TapeMap {
    return map(mustOn(this, "device.epoch_entry", epochPlan(epoch)).entry);
  }

  /** This device's entry for a later head: its id and keys, and its marker when it carries one (rule 244). */
  deviceEntry(): TapeMap {
    return map(mustOn(this, "device.device_entry", {}).entry);
  }

  /** A head of the members given, which must list this device, signed with the identity key; refused as rule 48 refuses it. Throws for
   * members that list an epoch of `vault` without the vault's security version in `ext.vault` (rule 141). */
  signHead(members: TapeMap): Result<{ readonly head: Uint8Array }> {
    return result(callOn(this, "device.sign_head", { members }), (results) => ({ head: bytes(results.head) }));
  }

  /** A head that changes the trusted set, on an account that has a line (crypto objects spec, rule 357): signed with the identity key and
   * held back in the core until its `set` statement is signed, so no head exists before its statement. `line` is the account's whole line
   * as the backend serves it, from its statement 0, which is checked against the chain as `BundleChain.verifyOwnLine` checks it before
   * anything is signed. Gives the act, the statement's `members`, the key id of the `signer` that signs it (the head's own trusted
   * signer), and, when that is this device's `biometric` key, what the key signs (`statement`); it is null when the words sign, through
   * `SyloCrypto.finishLineAct`, which gives the head with its statement. `line_mismatch` for a line that doesn't state the chain's last
   * head, or a head that neither changes the trusted set nor rotates; `stale_line` for an empty line. A native instance alone. */
  signHeadOnLine(input: {
    readonly chain: BundleChain;
    readonly members: TapeMap;
    readonly line: readonly Uint8Array[];
    readonly at: number;
  }): Result<LineActBegun> {
    const args = { chain: chainOf(this, input.chain), members: input.members, line: [...input.line], at: input.at };
    return result(callOn(this, "device.sign_head_on_line", args), (results) => lineActBegun(this, results));
  }

  /** `signChangeHead` on an account that has a line (rule 357): the head a device-change statement asks for, when it changes the trusted
   * set (a pairing a trusted `biometric` key approved adds the new device's), held back in the core until its `set` statement is signed,
   * as `signHeadOnLine` holds one. `line_mismatch` for a change that leaves the trusted set as it was: that head needs no statement, and
   * `signChangeHead` makes it. A native instance alone. */
  signChangeHeadOnLine(input: {
    readonly chain: BundleChain;
    readonly statement: Uint8Array;
    readonly entry?: TapeMap;
    readonly homing?: Uint8Array;
    readonly line: readonly Uint8Array[];
    readonly at: number;
  }): Result<LineActBegun> {
    const args = {
      chain: chainOf(this, input.chain),
      statement: input.statement,
      entry: own(input, "entry") ?? null,
      homing: own(input, "homing") ?? null,
      line: [...input.line],
      at: input.at,
    };
    return result(callOn(this, "device.sign_change_head_on_line", args), (results) => lineActBegun(this, results));
  }

  /** This account's card of the `peers` epoch `epoch` (rule 346): the epoch's recipient key and peer signing key, from the ARK, signed by
   * the identity key. The device checks it with `BundleChain.verifyOwnCard` once the head that lists the epoch is stored, and sends it to
   * the backend. A native instance alone. */
  peerCard(input: { readonly chain: BundleChain; readonly epoch: number; readonly at: number }): Result<{ readonly card: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), epoch: input.epoch, at: input.at };
    return result(callOn(this, "device.peer_card", args), (results) => ({ card: bytes(results.card) }));
  }

  /** New talk keys of this account (rules 372 to 375), made in one act: two secrets drawn in the core, the vault record that keeps them, which
   * no browser can read (its box is sealed to the current `talk-box` epoch), and the card the identity key signs for them. `n` counts from 1
   * after each rotation, and `now` is the device's clock. The record, `id` at version 1 under the kind `talk`, is stored before the card is
   * sent. Neither secret is given: `talk` holds them in the instance. `no_current_epoch` on a chain that lists no `talk-box` epoch yet, and `key_mismatch` for one this
   * account's secrets don't give the key of. A native instance alone. */
  makeTalk(input: { readonly chain: BundleChain; readonly n: number; readonly now: number }): Result<TalkMade> {
    const args = { chain: chainOf(this, input.chain), n: input.n, now: input.now };
    return result(callOn(this, "device.make_talk", args), (results) => talkMade(this, results));
  }

  /** The talk keys the rotation that made this device left to be stored (rule 383), or null when none wait: asked once the backend holds the
   * rotation's head and `chain` has it (`key_mismatch` before), and again at each start until `talkStored`. It gives the same card and the same
   * record's id each time, the record sealed anew at version 1: a version 1 the backend has already is this record, stored before the device
   * stopped. `no_current_epoch` on a chain that lists no `talk-box` epoch, which the device adds first. A native instance alone. */
  rotatedTalk(input: { readonly chain: BundleChain; readonly now: number }): Result<{ readonly made: TalkMade | null }> {
    const args = { chain: chainOf(this, input.chain), now: input.now };
    return result(callOn(this, "device.rotated_talk", args), (results) => ({ made: orNull(results.talk, (made) => talkMade(this, map(made))) }));
  }

  /** Says that `rotatedTalk`'s record and card are stored: this device keeps those keys no more, and `sealVault` then gives what the device
   * stores in place of the one that holds them. A native instance alone. */
  talkStored(): void {
    mustOn(this, "device.talk_stored", {});
  }

  /** Opens a talk record the backend served (rule 373): the public keys of the secrets it holds, which stay in the core behind `talk`. `seen` is the
   * highest version of the record the device met, or null. `openVaultItem`'s refusals, then the box's own. A record proves nothing by being
   * there: a device uses one only when its account's card names the same number and the same three keys (rule 374). A native instance alone. */
  openTalk(input: {
    readonly chain: BundleChain;
    readonly id: string;
    readonly version: number;
    readonly seen: number | null;
    readonly envelope: Uint8Array;
  }): Result<{ readonly keys: TalkKeys; readonly talk: Talk }> {
    const seen = required(input, "seen", "the highest version of the record the device met, or null");
    const args = { chain: chainOf(this, input.chain), id: input.id, version: input.version, seen, envelope: input.envelope };
    return result(callOn(this, "device.open_talk", args), (results) => ({
      keys: talkKeys(results),
      talk: new Talk(linkOf(this), number(results.handle)),
    }));
  }

  /** The head a device-change statement asks for after the chain's last (rules 111 and 114), carrying it, signed with the identity key and
   * checked to extend the chain; `entry` is the device it adds. The statement is this device's presence key's, through `prepare` and
   * `finish` with the type `"device-change"`. */
  signChangeHead(input: {
    readonly chain: BundleChain;
    readonly statement: Uint8Array;
    readonly entry?: TapeMap;
    readonly homing?: Uint8Array;
    readonly at: number;
  }): Result<{
    readonly head: Uint8Array;
  }> {
    const args = {
      chain: chainOf(this, input.chain),
      statement: input.statement,
      entry: own(input, "entry") ?? null,
      homing: own(input, "homing") ?? null,
      at: input.at,
    };
    return result(callOn(this, "device.sign_change_head", args), (results) => ({ head: bytes(results.head) }));
  }

  /** What the platform's key of `role` signs for an object; `v`, `type`, `by` and, where it has one, a random `nonce` are filled in, and the
   * object is checked as rule 48 checks it first. `wrong_key_role` for a background key where rule 32 needs a presence key. An intent naming an
   * activation and a lock opening name `proven`'s where it is given (written where the members leave it out, `wrong_audience` for another), and
   * on a marked device must (crypto objects spec, rule 369, `unproven_activation`). */
  prepare(type: DeviceSigned, members: TapeMap, role: KeyRole, options: { readonly proven?: ProvenActivation } = {}): Result<Prepared> {
    const outcome = callOn(this, "device.prepare", { type, members, role, ...provenArgument(this, own(options, "proven")) });
    return result(outcome, (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** What the platform's presence key (`biometric` or `passcode`) signs for a Remote grant (rule 308): either way, on or off. */
  signRemoteGrantPresence(input: RemoteGrantMembers & { readonly role: "biometric" | "passcode" }): Result<Prepared> {
    const outcome = callOn(this, "remote_grant.sign_presence", { ...remoteGrantArgs(input), role: input.role });
    return result(outcome, (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** What the platform's background key signs for a Remote grant that turns Remote off (rule 308): `wrong_key_role` for one that turns it on. */
  signRemoteGrantBackground(input: RemoteGrantMembers): Result<Prepared> {
    const outcome = callOn(this, "remote_grant.sign_background", remoteGrantArgs(input));
    return result(outcome, (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** The signed Remote grant, from a body one of the two `signRemoteGrant` calls made and the platform's DER signature over its message. */
  finishRemoteGrant(input: { readonly role: KeyRole; readonly body: Uint8Array; readonly signature: Uint8Array }): Result<{ readonly signed: Uint8Array }> {
    const args = { role: input.role, body: input.body, signature: input.signature };
    return result(callOn(this, "remote_grant.finish", args), (results) => ({ signed: bytes(results.signed) }));
  }

  /** The signed object, from a body `prepare` made and the platform's DER signature over its message: r and s with a low s (rule 15), checked
   * under this device's key of `role`. `bad_signature` for a signature that isn't DER or isn't that key's over that body. */
  finish(input: { readonly type: DeviceSigned; readonly role: KeyRole; readonly body: Uint8Array; readonly signature: Uint8Array }): Result<{
    readonly signed: Uint8Array;
  }> {
    const args = { type: input.type, role: input.role, body: input.body, signature: input.signature };
    return result(callOn(this, "device.finish", args), (results) => ({ signed: bytes(results.signed) }));
  }

  /** Begins a rotation from this device (crypto objects spec, rule 340): a new ARK made and kept in the core, this device's entry under a
   * new id, one new epoch of every scope kept and a link from each old epoch kept, and the new ARK's wrap. `authority` is the trusted signer:
   * this device's own trusted `biometric` key, whose rotate statement the platform then signs (`statement`), or the committed recovery key,
   * from `words`. With a key committed the typed `words` must give it; with none, `words` and the account's `wrap` commit them, or `newWords`
   * makes new ones (under a `biometric` authority alone). `statement_missing` where the words are no authority or the rotation would leave
   * words that open nothing, `unknown_key` for a `biometric` key the chain doesn't trust, `home_mismatch` while another device is the home.
   * On an account that has a line (rule 357), `line` is the whole line as the backend serves it, from its statement 0, checked against the
   * chain before anything is made: the rotation then makes its handoff, signed by the same trusted signer, and the card of the `peers`
   * rotation epoch, with the head. `line_mismatch` for a line that doesn't state the chain's last head. After a `head_conflict`, or when
   * the line moved, the device begins again on the new chain and line.
   * `talk` says the account has a talk card (rule 383): the rotation then makes its next talk keys and their card with the new ARK, and the
   * device it leaves keeps them, `sealVault` included, for `rotatedTalk`. They hold up nothing.
   * A phone's or a computer's native instance alone: the WebAssembly module leaves the call out, and `finishRotation` with it. */
  beginRotation(input: {
    readonly chain: BundleChain;
    readonly now: number;
    readonly authority: "biometric" | "words";
    readonly words?: string;
    readonly wrap?: Uint8Array;
    readonly newWords?: boolean;
    readonly dropScopes?: readonly string[];
    readonly dropEpochs?: readonly ScopeEpoch[];
    readonly line?: readonly Uint8Array[];
    readonly talk?: boolean;
  }): Result<{ readonly rotation: Rotation; readonly digest: Uint8Array; readonly statement: Prepared | null }> {
    const args = {
      chain: chainOf(this, input.chain),
      now: input.now,
      authority: input.authority,
      words: input.words ?? null,
      wrap: input.wrap ?? null,
      newWords: input.newWords === true,
      dropScopes: [...(input.dropScopes ?? [])],
      dropEpochs: (input.dropEpochs ?? []).map((entry) => ({ scope: entry.scope, epoch: entry.epoch })),
      line: input.line === undefined ? null : [...input.line],
      talk: input.talk === true,
    };
    return result(callOn(this, "device.rotate_begin", args), (results) => ({
      rotation: new Rotation(linkOf(this), number(results.handle)),
      digest: bytes(results.digest),
      statement: results.body === null || results.body === undefined ? null : { body: bytes(results.body), message: bytes(results.message) },
    }));
  }

  /** Finishes a rotation this device began, with the platform's DER signature of the rotate statement when its `biometric` key is the
   * authority: the rotation head, signed by the identity it replaces and checked to extend `chain`; the wrap to post with it in one request;
   * new words when the rotation made them, to show once; and this device as the head lists it, holding the new ARK. The device seals that one
   * to its vault beside the old one before it posts anything, and drops the old one only once the backend's answer shows the head stored and
   * it has pinned it. The rotation is used once, whatever the answer. On an account that has a line it gives the `handoff` and the new
   * `card` too, which the device stores with the new ARK and posts with the head in one request; both are null with no line. A rotation
   * on a line that a `biometric` key signs needs that key's second signature, for the handoff: this call refuses it `statement_missing`,
   * and `holdRotation` and `finishHandoff` make that one. */
  finishRotation(input: {
    readonly rotation: Rotation;
    readonly chain: BundleChain;
    readonly statement?: { readonly body: Uint8Array; readonly signature: Uint8Array };
  }): Result<RotationMade> {
    const args = {
      rotation: handleOf(input.rotation, linkOf(this)),
      chain: chainOf(this, input.chain),
      body: input.statement?.body ?? null,
      signature: input.statement?.signature ?? null,
      hold: false,
    };
    try {
      return result(callOn(this, "device.rotate_finish", args), (results) => rotationMade(this, results));
    } finally {
      holding(input.rotation).dropped = true;
    }
  }

  /** Makes the head of a rotation this device began, as `finishRotation` does, and holds it back in the core while its handoff waits for
   * this device's `biometric` key (rule 357): no head before its statement. It gives `held` and `handoff`, what that key signs next, under
   * the same presence check where the platform allows two signatures and under a second prompt where it doesn't; `finishHandoff` then
   * gives the rotation. A prompt the person cancels ends it here: drop `held`, and nothing changed. Where no handoff waits (no line, or
   * the words signed it) it gives the rotation at once, as `made`. */
  holdRotation(input: {
    readonly rotation: Rotation;
    readonly chain: BundleChain;
    readonly statement?: { readonly body: Uint8Array; readonly signature: Uint8Array };
  }): Result<
    { readonly held: Rotation; readonly handoff: Prepared; readonly made: null } | { readonly held: null; readonly handoff: null; readonly made: RotationMade }
  > {
    const args = {
      rotation: handleOf(input.rotation, linkOf(this)),
      chain: chainOf(this, input.chain),
      body: input.statement?.body ?? null,
      signature: input.statement?.signature ?? null,
      hold: true,
    };
    try {
      return result(callOn(this, "device.rotate_finish", args), (results) =>
        results.held === null || results.held === undefined
          ? { held: null, handoff: null, made: rotationMade(this, results) }
          : { held: new Rotation(linkOf(this), number(results.held)), handoff: { body: bytes(results.body), message: bytes(results.message) }, made: null },
      );
    } finally {
      holding(input.rotation).dropped = true;
    }
  }

  /** Finishes a rotation `holdRotation` held, with the platform's DER signature of its handoff: the head, the handoff and the new card
   * together. The held rotation is used once, whatever the answer. */
  finishHandoff(input: { readonly held: Rotation; readonly body: Uint8Array; readonly signature: Uint8Array }): Result<RotationMade> {
    const args = { held: handleOf(input.held, linkOf(this)), body: input.body, signature: input.signature };
    try {
      return result(callOn(this, "device.rotate_handoff", args), (results) => rotationMade(this, results));
    } finally {
      holding(input.held).dropped = true;
    }
  }

  /** An intent's keys, sealed to the activation key object it names (rule 74): the session frame's `sealedKeys`. On a device of an instance with a
   * server, only for its own account; on a marked one (rule 369), only to a proven activation, given as `proven` (`unproven_activation`). */
  sealIntentKeys(input: IntentKeysTo & { readonly intent: Uint8Array }): Result<{ readonly sealed: Uint8Array }> {
    return result(callOn(this, "device.seal_intent_keys", intentKeysArguments(this, input)), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** A scope wrap for the web entry `web` of `chain`'s last head (crypto objects spec, rule 256): the secret of `scope`'s epoch `epoch`, derived
   * here and sealed to the entry's recipient as that head lists it, never one a caller names. `wrong_device` for an entry the head doesn't list as a
   * web entry, `scope_not_granted` for a scope a web device may not hold or an epoch the head doesn't list. */
  sealScopeWrap(input: {
    readonly chain: BundleChain;
    readonly web: Uint8Array;
    readonly scope: string;
    readonly epoch: number;
  }): Result<{ readonly envelope: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), web: input.web, scope: input.scope, epoch: input.epoch };
    return result(callOn(this, "device.seal_scope_wrap", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** Opens an envelope of `scope` as a device reads one in use (backend API spec, rule 32). */
  open(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly envelope: Uint8Array;
    readonly authenticated: boolean;
  }): Result<Opened> {
    const args = {
      chain: chainOf(this, input.chain),
      scope: input.scope,
      ctx: copied(input.ctx),
      envelope: input.envelope,
      authenticated: input.authenticated,
    };
    return result(callOn(this, "device.open", args), (results) => ({ plaintext: bytes(results.plaintext), authenticated: results.authenticated === true }));
  }

  /** Seals authenticated to the scope's current epoch at `now`, as a device writes a record or blob. */
  seal(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly plaintext: Uint8Array;
    readonly now: number;
  }): Result<{ readonly envelope: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), scope: input.scope, ctx: copied(input.ctx), plaintext: input.plaintext, now: input.now };
    return result(sealOn(this, "device.seal", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** New recovery words and the ARK wrap they open (rules 30 and 89). The words are a secret: show them once, then drop them. */
  recovery(chain: BundleChain): { readonly words: string; readonly wrap: Uint8Array } {
    const results = mustOn(this, "device.recovery", { chain: chainOf(this, chain) });
    return { words: text(results.words), wrap: bytes(results.wrap) };
  }

  /** A deposit (rule 83): the scope secrets a routine, task or renewal intent names, sealed to the key-release Worker's recipient key. */
  deposit(input: { readonly keyreleasePk: Uint8Array; readonly intent: Uint8Array }): Result<{ readonly deposit: Uint8Array }> {
    const args = { keyreleasePk: input.keyreleasePk, intent: input.intent };
    return result(callOn(this, "device.deposit", args), (results) => ({ deposit: bytes(results.deposit) }));
  }

  /** The head that takes the Sylo in (`home` the device) or brings it back (`home` null), with the home statement a presence key signed
   * (crypto objects spec, rules 265 to 267): the last head's devices and epochs, signed with the identity key and checked to extend the chain. */
  signHomeHead(input: { readonly chain: BundleChain; readonly statement: Uint8Array; readonly home: Uint8Array | null; readonly at: number }): Result<{
    readonly head: Uint8Array;
  }> {
    const args = {
      chain: chainOf(this, input.chain),
      statement: input.statement,
      home: required(input, "home", "home is the device the head names, or null to bring the Sylo back: every caller says which"),
      at: input.at,
    };
    return result(callOn(this, "device.sign_home_head", args), (results) => ({ head: bytes(results.head) }));
  }

  /** The scope epochs a home's release gives for an intent (key release spec, rule 62's step 8): those the chain's last head still lists, each
   * secret derived from the ARK and checked against it (`key_mismatch`); none when every epoch was dropped. */
  homeReleaseScopes(input: { readonly chain: BundleChain; readonly intent: Uint8Array }): Result<{ readonly scopes: readonly ScopeEpoch[] }> {
    const args = { chain: chainOf(this, input.chain), intent: input.intent };
    return result(callOn(this, "device.home_release_scopes", args), (results) => ({ scopes: scopeList(results.scopes) }));
  }

  /** A home's release (crypto objects spec, rule 280): the scope secrets of `scopes`, derived from the ARK, sealed to the runtime's
   * activation key object with the context naming the home receipt the keeper signed. */
  sealHomeRelease(input: {
    readonly chain: BundleChain;
    readonly activationKey: Uint8Array;
    readonly receipt: Uint8Array;
    readonly scopes: readonly ScopeEpoch[];
  }): Result<{ readonly release: Uint8Array }> {
    const args = {
      chain: chainOf(this, input.chain),
      activationKey: input.activationKey,
      receipt: input.receipt,
      scopes: input.scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
    };
    return result(callOn(this, "device.seal_home_release", args), (results) => ({ release: bytes(results.release) }));
  }

  /** The Unlock Log entry a device writes for an intent it signed (backend API spec, rules 67 and 75), carrying its log pin when it has one,
   * with the platform's DER signature of the chain's `logPinMessage`: `bad_signature` for one that isn't its background key's over that pin. */
  logEntry(input: {
    readonly chain: BundleChain;
    readonly intent: Uint8Array;
    readonly at: number;
    readonly now: number;
    readonly pin?: LogHead & { readonly signature: Uint8Array };
  }): Result<{
    readonly envelope: Uint8Array;
  }> {
    const pin = own(input, "pin");
    const args = {
      chain: chainOf(this, input.chain),
      intent: input.intent,
      at: input.at,
      now: input.now,
      pin: pin === undefined ? null : { ...logHeadArguments(pin), signature: pin.signature },
    };
    return result(sealOn(this, "device.log_entry", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** What the device keeps between launches (its ARK, id and keys), sealed to the platform's vault key: what the phone stores. */
  sealVault(vaultPk: Uint8Array): Result<{ readonly vault: Uint8Array }> {
    return result(callOn(this, "device.seal_vault", { vaultPk }), (results) => ({ vault: bytes(results.vault) }));
  }

  /** This phone's notice keys for its notification extension (core `notice_keys`): the current `conversation` and `core` epochs, and each
   * previous one for 75 minutes after a turn, sealed to the extension's key `noticePk`, so the extension opens a sealed notice (backend API
   * spec, rule 109) and nothing else. `wrong_device` once `chain`'s last head no longer lists this device. A phone's native instance alone:
   * the WebAssembly module leaves the call out. */
  sealNoticeKeys(input: { readonly chain: BundleChain; readonly noticePk: Uint8Array; readonly now: number }): Result<{ readonly sealed: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), noticePk: input.noticePk, now: input.now };
    return result(callOn(this, "device.seal_notice_keys", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** The head adding the vault to an account made before it (crypto objects spec, rule 119): the last head's members with an epoch of
   * `vault` current from `from` and the vault's security version, made at `at`, signed with the identity key and checked to extend the
   * chain. Throws for a chain that has the vault already. */
  signVaultHead(input: { readonly chain: BundleChain; readonly from: number; readonly at: number }): Result<{ readonly head: Uint8Array }> {
    return vaultHeadOn(this, "device", input);
  }

  /** The head that drops each web entry past its `until` at `at`, or whose id is in `retired`, in a head of its own with rule 257's new epochs and
   * no device-change statement (crypto objects spec, rules 251 and 257): `null` when none lapsed. A device recovered with its words signs it too. */
  signLapsedHead(input: {
    readonly chain: BundleChain;
    readonly retired: readonly Uint8Array[];
    readonly at: number;
  }): Result<{ readonly head: Uint8Array | null }> {
    return lapsedHeadOn(this, "device", input);
  }

  /** A version of a vault record (rules 121 and 122): the item, authenticated, to the current `vault` epoch, with the record's context;
   * `id` is the record's id, which the core makes when given null. Throws before the vault is added (`vaultSecurity` 0). */
  sealVaultItem(input: VaultSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
    return sealVaultItemOn(this, "device", input);
  }

  /** Opens a version of a vault record the backend served for the record and version asked for (rule 123): `wrong_context` for one served
   * as another, `wrong_account`, `wrong_item`, and `stale_item` for a version older than `seen`. Throws before the vault is added. */
  openVaultItem(input: VaultOpenInput): Result<{ readonly item: VaultItem }> {
    return openVaultItemOn(this, "device", input);
  }

  /** A vault record's labels alone (rule 142): opened and checked as `openVaultItem` opens it, with its refusals, and a login's password
   * and note wiped in the core, never handed over. What the vault's list and a sign-in card's saved logins are built from. */
  openVaultLabels(input: VaultOpenInput): Result<{ readonly labels: VaultLabels }> {
    return openVaultLabelsOn(this, "device", input);
  }

  /** A call's recording part opened for playback (crypto objects spec, rule 173), with the secret of the epoch of `scope` the chain's last
   * head lists with the key id the part names (`wrong_recipient` for none), for the call it should be of (`wrong_context`); its segments in
   * order, each of this part (`wrong_part`) and in its place (`out_of_order`). No audio comes back from a part that fails. */
  openRecordingPart(input: RecordingPartInput): Result<OpenedPart> {
    return openPartOn(this, "device", input);
  }

  /** A saved login sealed for one fill straight from its record (rule 143): the fill key checked for the request's run, a password's
   * field, an `exp` within 10 minutes of `now`, the record opened as a login, the request's origin among its origins, and the fill sealed
   * to the key. Gives the seal alone: nothing of the login leaves the core. `wrong_run`, `wrong_kind`, `invalid_object`, the record's
   * codes, `wrong_origin`. Throws before the vault is added. */
  sealVaultFill(input: VaultFillInput): Result<{ readonly sealed: Uint8Array }> {
    return sealVaultFillOn(this, "device", input);
  }

  /** A saved login sealed for one fill with its allowance (rule 183): `sealVaultFill`'s checks and codes, but the request's origin may be
   * one the login's allowance takes in (`loginMatch`'s `site`) as well as one of its origins. What a device of this version seals with. */
  sealLoginFill(input: VaultFillInput): Result<{ readonly sealed: Uint8Array }> {
    return sealLoginFillOn(this, "device", input);
  }

  /** A saved login's pod copy (rule 300), straight from its record: opened as a login, refused (`not_own`) unless it says `own` in its `ext.fills`,
   * made with the person's own never-fill hosts of its domains and sealed to the current `logins` epoch at `at`, so the password never leaves the
   * core. Gives the seal and the registrable domains the Durable Object files it under. Throws before the vault is added; `no_current_epoch`
   * before the bundle lists `logins`. */
  sealPodLogin(input: PodLoginInput): Result<{ readonly sealed: Uint8Array; readonly domains: readonly string[] }> {
    return sealPodLoginOn(this, "device", input);
  }

  /** A pod copy your Sylo made, adopted into the Vault (rule 362): opened with the `logins` secret of the epoch its header names, authenticated, and
   * written as the vault record of a `login` at its `item` and version 1 with the copy's origins, username and password, `ext.fills` of `own` and
   * `ext.made` of `pod`, sealed to the current `vault` epoch at `now`. Gives the record's envelope alone: the password never leaves the core.
   * `not_made` for a copy a device made, `wrong_account`, `wrong_item`, `invalid_object`. Throws before the vault is added. */
  adoptPodLogin(input: AdoptPodLoginInput): Result<{ readonly envelope: Uint8Array }> {
    return adoptPodLoginOn(this, "device", input);
  }

  /** A seed sealed from the key URI or key the person scanned or typed (rules 174 and 175), read in the core so its secret never reaches
   * JavaScript, with their choices; `id` null makes a new record's. `invalid_otp`, `unsupported_otp`, then `sealVaultItem`'s codes. Throws
   * before the vault is added. */
  sealOtp(input: SeedSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
    return sealOtpOn(this, "device", input);
  }

  /** A seed's labels alone (rule 179), opened and checked as a vault record is (rule 123), its secret wiped in the core. No call gives a
   * sealed seed's secret back: `openVaultItem` refuses a seed's record. Throws before the vault is added. */
  openOtpLabels(input: SeedOpenInput): Result<{ readonly labels: SeedLabels }> {
    return openOtpLabelsOn(this, "device", input);
  }

  /** A seed's code sealed for one fill straight from its record (rules 177 and 178): the fill key checked for the request's run, a code's
   * field, the record opened as a seed, the request's origin taken in by its origins or allowance, the code of the step holding `now`
   * typed until the end of the next, sealed to the key. Gives the seal alone. `wrong_run`, `wrong_kind`, the record's codes, `wrong_origin`. */
  sealOtpFill(input: SeedFillInput): Result<{ readonly sealed: Uint8Array }> {
    return sealOtpFillOn(this, "device", input);
  }

  /** A seed's current code for the person's own screen (rule 229): the record opened as a seed inside the core, its code at `now` worked out
   * and given back with when its step ends and the seed's digits and step. The secret never leaves; the code is not sealed and goes nowhere
   * but to the caller, who has made the biometric check first. The record's codes (`stale_item`, `wrong_context`, ...). */
  showOtpCode(input: SeedShowInput): Result<ShownSeedCode> {
    return showOtpCodeOn(this, "device", input);
  }

  /** A login or seed allowed on one more origin of its registrable domain, or all of them, at the person's yes (rule 182): its next version
   * sealed in one step, so its password or secret never leaves the core. `already_allowed` for an origin it takes in, `wrong_origin` for one
   * of another registrable domain, `invalid_object` for a seventeenth origin, then the record's codes. */
  allowOrigin(input: AllowOriginInput): Result<{ readonly envelope: Uint8Array; readonly version: number }> {
    return allowOriginOn(this, "device", input);
  }

  /** Another password manager's export imported in one step (crypto objects spec, rules 190 to 194): read in the core (by its path on a
   * phone, which reads the file itself), each login and authenticator key sealed as a vault record of a new id, and only the records and
   * the counts given back. `too_large` over 5 MiB or 10000 records, `invalid_object` for a file that isn't an export. Throws before the vault
   * is added. */
  importLogins(input: ImportInput): Result<{ readonly records: readonly ImportedRecord[]; readonly counts: ImportCounts }> {
    return importLoginsOn(this, "device", input);
  }

  /** Some of the vault's logins opened and kept in the instance for an import (crypto objects spec, rule 194): call it with as many as one call
   * takes, again with the `into` it gave, and then `importLogins` with it as `held`. A record that does not open, is another account than its
   * entry names or holds what its entry does not say is left out and counted. Throws before the vault is added. */
  holdLogins(input: HoldInput): Result<HeldCounts> {
    return holdLoginsOn(this, "device", input);
  }

  /** The action object of a purchase from the card store (crypto objects spec, rule 154), made on the device from the payment request the
   * person approves and the card they picked (its vault record's id), with an `exp` no later than the request's: the card only as its
   * blinded reference. Gives the action and its id; the approval of it is the device's `biometric` key's, `count` 1, its `exp` no later. */
  cardAction(input: { readonly chain: BundleChain; readonly request: PaymentRequest; readonly card: string; readonly exp: number }): Result<{
    readonly action: Uint8Array;
    readonly id: Uint8Array;
  }> {
    return cardActionOn(this, "device", input);
  }

  /** The action object of a sign-in with another company's account (crypto objects spec, rule 293), made on the device from the request the
   * person approves, with an `exp` no later than the request's. Gives the action and its id, which the approval names; the approval is the
   * device's `biometric` key's, `count` 1, lasting at most two minutes (rule 294). */
  ssoAction(input: { readonly chain: BundleChain; readonly request: SsoRequest; readonly exp: number }): Result<{
    readonly action: Uint8Array;
    readonly id: Uint8Array;
  }> {
    return ssoActionOn(this, "device", input);
  }

  /** A version of a card's vault record (rules 148 and 149), sealed as a vault item of the kind `card`: `card_code` for one with a member
   * naming the card's code, `invalid_object` for a number without its Luhn check digit. Throws before the vault is added. */
  sealCard(input: CardSealInput): Result<{ readonly envelope: Uint8Array; readonly id: string }> {
    return sealCardOn(this, "device", input);
  }

  /** A card opened whole, for the person to see it on this device (rule 150), with `openVaultItem`'s refusals and `card_code`. */
  openCard(input: CardOpenInput): Result<{ readonly item: CardItem }> {
    return result(openCardOn(this, "device", "open_vault_item", input), (results) => ({ item: cardItem(results.item) }));
  }

  /** A card's labels alone (rule 150), its number and address wiped in the core: what the card list and the payment card are built from. */
  openCardLabels(input: CardOpenInput): Result<{ readonly labels: CardLabels }> {
    return result(openCardOn(this, "device", "open_vault_labels", input), (results) => ({ labels: cardLabels(results.labels) }));
  }

  /** Sends the card for a purchase this device approved, from the core's own HTTPS client (rules 158 to 161): the approval, its biometric
   * key (this device's own), the code, the recogniser and the paused request checked first, the amount looked up when the recogniser says,
   * the card opened from its record, the request built with it and sent once to the approval's host, and the processor's answer rewritten.
   * A refusal before sending is a code; after, `CardPaid` says whether the card went. The code is used up whatever this returns; the card
   * and the request built never reach JavaScript. The send runs off the JavaScript thread, so the instance's other calls go on meanwhile, and
   * the promise settles once the processor answered or the send failed, within the client's deadline. Only a phone's instance has the client:
   * elsewhere this rejects. */
  async payWithCard(input: CardPayInput): Promise<Result<CardPaid>> {
    const request = required(input, "request", "the paused request");
    const args = {
      chain: chainOf(this, input.chain),
      code: handleOf(input.code, linkOf(this)),
      action: input.action,
      approval: input.approval,
      recogniser: input.recogniser,
      request: { method: request.method, url: request.url, headers: request.headers.map(([name, value]) => [name, value]), body: request.body },
      id: input.id,
      version: input.version,
      seen: required(input, "seen", "the highest version of the record the device met, or null"),
      envelope: input.envelope,
      now: input.now,
    };
    let sending: Promise<Outcome>;
    try {
      const link = linkOf(this);
      sending = link.pay("device.card_pay", { ...args, handle: handleOf(this, link) });
    } finally {
      holding(input.code).dropped = true;
    }
    return result(await sending, cardPaid);
  }
}

/** The code the person typed for one purchase, held in the instance (crypto objects spec, rule 161): `payWithCard` uses it up, and dropping
 * it before then wipes it. */
export class CardCode extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "card_code");
    Object.seal(this);
  }
}

/** A vault being opened: the core's blinding of the point the platform's vault key is asked about. `openVault` uses it up. */
/** One side of a pairing (crypto objects spec, rules 105 to 113), held in the instance: its handshake, then its key, then what it offered or
 * opened. Each step runs once; dropping it wipes every key it held. */
export class Pairing extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "pairing");
    Object.seal(this);
  }

  /** Finishes the handshake with the other side's share (rule 106): `expired` past the code's exp and two minutes, `invalid_share` for a
   * share that isn't one. Either refusal ends the pairing. */
  finish(input: { readonly peer: Uint8Array; readonly now: number }): Result<Empty> {
    return result(callOn(this, "pairing.finish", { peer: input.peer, now: input.now }), () => ({}));
  }

  /** The joiner's offer for a new device whose keys the platform holds (rule 109): a new device id made in the core, the keys' public halves
   * and the label; the box to send, and the entry the transfer's head must list. */
  offerDevice(input: { readonly label: string; readonly keys: readonly PlatformKey[]; readonly marker?: DeviceMarker }): Result<{
    readonly box: Uint8Array;
    readonly entry: TapeMap;
  }> {
    const outcome = callOn(this, "pairing.offer", { label: input.label, keys: platformKeys(input.keys), marker: marker(input) });
    return result(outcome, (results) => ({ box: bytes(results.box), entry: map(results.entry) }));
  }

  /** The joiner's offer for a dev device, whose keys the core makes and keeps (rule 63): for the terminal client and tests. */
  offerDevDevice(input: { readonly label: string }): Result<{ readonly box: Uint8Array; readonly entry: TapeMap }> {
    const outcome = callOn(this, "pairing.offer", { label: input.label, dev: true });
    return result(outcome, (results) => ({ box: bytes(results.box), entry: map(results.entry) }));
  }

  /** A browser's offer (rule 109): its label and its session key, the public half of a non-extractable WebCrypto ECDSA P-256 key. */
  offerBrowser(input: {
    readonly label: string;
    readonly browser: Uint8Array;
    readonly hands?: boolean;
    /** Ignored: a hands offer always says the extension accepts a grant that lasts (rule 264) and one a full device's background key signed (rule 112). */
    readonly lasting?: boolean;
  }): Result<{ readonly box: Uint8Array }> {
    const args = { label: input.label, browser: input.browser, hands: own(input, "hands") ?? null, lasting: own(input, "lasting") ?? null };
    return result(callOn(this, "pairing.offer", args), (results) => ({ box: bytes(results.box) }));
  }

  /** The approver opens the joiner's offer against its pinned chain (rule 110), to show the person before they approve. */
  openOffer(input: { readonly chain: BundleChain; readonly box: Uint8Array }): Result<OpenedOffer> {
    return result(callOn(this, "pairing.open_offer", { chain: chainOf(this, input.chain), box: input.box }), (results) => ({
      label: text(results.label),
      device: orNull(results.device, map),
      browser: orNull(results.browser, bytes),
      hands: results.hands === true,
      lasting: results.lasting === true,
      background: results.background === true,
      web: orNull(results.web, openedWebOffer),
    }));
  }

  /** The joiner's web join, first step (rules 246 and 254): a web entry of a new id, the background and passkey keys (each 65 bytes, from `0x04`)
   * the browser made, lasting until `until`, and a recipient made in the core, whose secret the pairing keeps; the body of the `web-join` the
   * passkey signs, naming this pairing, the entry and `scopes` (a subset of `connectors`, `conversation`, `core`, `files`, `profile` and `vault`,
   * in that order), and the challenge to ask the passkey to sign it with. Finish it with `webOffer`. */
  webJoin(input: {
    readonly background: Uint8Array;
    readonly passkey: Uint8Array;
    readonly scopes: readonly string[];
    readonly until: number;
  }): Result<WebJoinMade> {
    const args = { background: input.background, passkey: input.passkey, scopes: [...input.scopes], until: input.until };
    return result(callOn(this, "pairing.web_join", args), (results) => ({
      entry: map(results.entry),
      body: bytes(results.body),
      challenge: text(results.challenge),
    }));
  }

  /** The joiner's offer for the web entry `webJoin` made, second step (rules 108 and 109): the `web-join` as the passkey signed it, sealed in the
   * offer with the entry and `label`. The passkey's signature is the approver's to check (`openOffer`, rule 110). */
  webOffer(input: { readonly label: string; readonly signed: PasskeySignature }): Result<{ readonly box: Uint8Array; readonly entry: TapeMap }> {
    const { sig, ad, cd } = input.signed;
    const outcome = callOn(this, "pairing.web_offer", { label: input.label, sig, ad, cd });
    return result(outcome, (results) => ({ box: bytes(results.box), entry: map(results.entry) }));
  }

  /** The approver's transfer for a web entry (rule 111): the account, the head `signChangeHead` made and the secret of each epoch the head lists of
   * the scopes the offer's join asked for, derived in the core from the ARK `device` holds, sealed. Never the ARK. `wrong_device` for a head that
   * doesn't add the offered entry with its statement; `scope_not_granted` for a scope the account lists no epoch of. */
  transferWeb(input: {
    readonly chain: BundleChain;
    readonly head: Uint8Array;
    readonly device: PlatformDevice | DevDevice;
  }): Result<{ readonly box: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), head: input.head, device: handleOf(input.device, linkOf(this)) };
    return result(callOn(this, "pairing.transfer_web", args), (results) => ({ box: bytes(results.box) }));
  }

  /** The approver's transfer for a device (rule 111): the account, the head `signChangeHead` made, and the ARK `device` holds, sealed in the
   * core. `wrong_device` for a head that doesn't add the offered entry with its statement. */
  transferDevice(input: {
    readonly chain: BundleChain;
    readonly head: Uint8Array;
    readonly device: PlatformDevice | DevDevice;
  }): Result<{ readonly box: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), head: input.head, device: handleOf(input.device, linkOf(this)) };
    return result(callOn(this, "pairing.transfer_device", args), (results) => ({ box: bytes(results.box) }));
  }

  /** The approver's transfer for a browser (rule 111): the account and the grant, a web intent naming the offered session key, sealed; for an
   * offer that asked for hands, a hands intent. With `head`, the bytes of the chain's last head, which the grant names as its `bundle`: always
   * for hands, and from crypto objects 1.33 for a web grant too, which the browser pins (rule 285). */
  transferBrowser(input: { readonly chain: BundleChain; readonly grant: Uint8Array; readonly head?: Uint8Array }): Result<{ readonly box: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), grant: input.grant, head: own(input, "head") ?? null };
    return result(callOn(this, "pairing.transfer_browser", args), (results) => ({ box: bytes(results.box) }));
  }

  /** The joiner opens its transfer (rule 112). A device passes the chain the backend served it, up to the head before the transfer's, and
   * gets its device (the ARK inside the core), the chain to its head, its new pin, and that head's bytes (`head`, whose id is
   * `summary.head`), which it posts itself; a browser gets its grant. `expect` is an account the joiner already belongs to. */
  openTransfer(input: { readonly box: Uint8Array; readonly heads?: readonly Uint8Array[]; readonly expect?: Uint8Array }): Result<JoinedPairing> {
    const heads = own(input, "heads");
    const args = { box: input.box, heads: heads === undefined ? null : [...heads], expect: own(input, "expect") ?? null };
    const link = linkOf(this);
    return result(callOn(this, "pairing.open_transfer", args), (results): JoinedPairing => {
      if (results.web_device !== undefined) {
        return {
          joined: "web",
          webDevice: new WebDevice(link, number(results.web_device)),
          chain: new BundleChain(link, number(results.chain)),
          summary: summary(map(results.summary)),
          head: bytes(results.head),
          scopes: scopeList(results.scopes),
        };
      }
      if (results.device === undefined) {
        return {
          joined: "browser",
          account: bytes(results.account),
          grant: bytes(results.grant),
          id: bytes(results.id),
          exp: number(results.exp),
          kind: text(results.kind) === "hands" ? "hands" : "web",
          head: orNull(results.head, bytes),
          label: orNull(results.label, text),
          pin: orNull(results.head_id, (id) => ({ account: bytes(results.account), seq: number(results.head_seq), head: bytes(id) })),
        };
      }
      const handle = number(results.device);
      const device = text(results.family) === "dev" ? new DevDevice(link, handle) : new PlatformDevice(link, handle);
      const chain = new BundleChain(link, number(results.chain));
      return { joined: "device", device, chain, summary: summary(map(results.summary)), head: bytes(results.head) };
    });
  }
}

export class VaultRequest extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "vault_request");
    Object.seal(this);
  }
}

/** What opening a chat's alert waits with for the phone key's answer, held in the instance until `openAlert` uses it. */
export class AlertRequest extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "alert_request");
    Object.seal(this);
  }
}

/** A rotation a device began (crypto objects spec, rule 340), held in the instance with its new ARK until `finishRotation` uses it, or one
 * whose head is made and held back until its handoff is signed (rule 357). Dropping it wipes that ARK and the head: nothing was posted,
 * so nothing is lost. */
export class Rotation extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "rotation");
    Object.seal(this);
  }
}

function talkMade(device: PlatformDevice, results: TapeMap): TalkMade {
  return {
    id: text(results.id),
    envelope: bytes(results.envelope),
    card: bytes(results.card),
    keys: talkKeys(results),
    talk: new Talk(linkOf(device), number(results.handle)),
  };
}

/** What shows that talk keys are their account's newest (crypto objects spec, rule 374), which every call that signs or seals takes: the
 * account's own chain, and the newest talk card the device has of it. */
export interface NewestTalkCard {
  readonly chain: BundleChain;
  readonly newest: Uint8Array;
}

/** The members of a call that signs or seals with `talk`'s keys. */
function newestCard(talk: Talk, input: NewestTalkCard): TapeMap {
  return { chain: chainOf(talk, input.chain), newest: input.newest };
}

/** The secrets of one talk record, held in the instance with every chat secret made or opened with them (crypto objects spec, rule 374). No call
 * gives one. It opens what was sealed to its card, old or new. It signs and seals only while its card is the account's newest: each such call
 * refuses with `verifyOwnTalkCard`'s codes for the card given, and `unknown_key` when these aren't its keys. Dropping it wipes the secrets; a
 * key set is then opened again. A full device's, from `makeTalk` or `openTalk`, on a native instance alone. A web device's (change `web-talk`,
 * rule 390), from `WebDevice.openTalkWrap` or `openTalkRest`, holds the talk secret alone, is compared with the newest card by `pk` and `spk`, and
 * answers only what a key page asks (the client protocol's rule 1176): `openKeySet`, `makeKeySet`, `openInvite`, `openMessage`, `sealMessage`,
 * `openGroupName`, `openMemberName`, `makeRemoval`, `makeCardEntries` that bring the other person's card, `makeAlert` and `makeGroupAlert`.
 * Those are the key page's module's (`sylo_crypto_key_page.wasm`) and a native instance's: the Workers' release module has none of them, and
 * each throws there as a call it has no operation for. */
export class Talk extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "talk");
    Object.seal(this);
  }

  /** Opens a chat's key set and keeps its secret, in the place of one it had for that epoch (rule 378): `checkChatKeySet`'s codes, `card` being
   * its maker's; `wrong_recipient` for a set that isn't for this card; the codes of its box; and `key_mismatch` for a secret that isn't the
   * one the set names. The caller opens a set only once the chat holds it. */
  openKeySet(input: {
    readonly chat: string;
    readonly epoch: number;
    readonly set: Uint8Array;
    readonly card: Uint8Array;
    /** For a group's set (rule 386): the `check` of each earlier epoch's set whose secret it may hand on, which each secret is held to. */
    readonly checks?: readonly { readonly epoch: number; readonly check: Uint8Array }[];
  }): Result<Empty> {
    const checks = (own(input, "checks") ?? []).map(({ epoch, check }) => ({ epoch, check }));
    const args = { chat: input.chat, epoch: input.epoch, set: input.set, card: input.card, checks };
    return result(callOn(this, "talk.open_key_set", args), () => ({}));
  }

  /** The key set of a chat's next epoch (rule 378), with a new secret drawn in the core, for this account's newest card and `others`, the newest
   * card of each other person, which the caller checked in the chat's log. It keeps the secret. When the chat takes another device's set for
   * that epoch instead, the caller opens that one here before it seals anything. `log` is the newest entry it has. */
  makeKeySet(
    input: NewestTalkCard & {
      readonly chat: string;
      readonly epoch: number;
      readonly others: readonly Uint8Array[];
      readonly log: ChatLogPlace;
      readonly at: number;
      /** A group's set (rule 386): the members it leaves out, each on a line statement of theirs; each account and earlier epoch whose secret,
       * kept here, it hands on; and the names, which it seals under its own secret. */
      readonly group?: {
        readonly out: readonly { readonly account: Uint8Array; readonly n: number; readonly id: Uint8Array }[];
        readonly missed: readonly { readonly account: Uint8Array; readonly epoch: number }[];
        readonly names: GroupNames;
      };
    },
  ): Result<{ readonly set: Uint8Array }> {
    const log = logPlaceArguments(input.log);
    const group = own(input, "group");
    const groupArgs =
      group === undefined
        ? null
        : {
            out: group.out.map(({ account, n, id }) => ({ account, n, id })),
            missed: group.missed.map(({ account, epoch }) => ({ account, epoch })),
            names: groupNamesArguments(group.names),
          };
    const args = { ...newestCard(this, input), chat: input.chat, epoch: input.epoch, others: [...input.others], log, at: input.at, group: groupArgs };
    return result(callOn(this, "talk.make_key_set", args), (results) => ({ set: bytes(results.set) }));
  }

  /** Signs and seals a message (rule 379). `words` are as `itemText` makes them. `id` is null for a new message, whose id the core draws, and the
   * message's own when it is signed again. `count` is the sender's own count, `prev` the `hash` of the sender's message before it, and `seen` and
   * `log` the newest message and entry the device has. It gives the envelope, its SHA-256 as `hash`, and the id. `wrong_recipient` when no
   * key set of the epoch was made or opened here; `invalid_object` for words the rule refuses. */
  sealMessage(
    input: NewestTalkCard & {
      readonly chat: string;
      readonly epoch: number;
      readonly id: Uint8Array | null;
      readonly count: number;
      readonly prev: Uint8Array;
      readonly words: string;
      readonly reply?: Uint8Array;
      readonly seen: ChatRunPlace;
      readonly log: ChatLogPlace;
      readonly at: number;
      /** In a group, 1 to 19 accounts it mentions, in increasing order of their bytes, none the sender's (rule 388). */
      readonly mentions?: readonly Uint8Array[];
    },
  ): Result<{ readonly id: Uint8Array; readonly envelope: Uint8Array; readonly hash: Uint8Array }> {
    const args = {
      ...newestCard(this, input),
      chat: input.chat,
      epoch: input.epoch,
      id: required(input, "id", "the message's id when it is signed again, or null for a new message"),
      count: input.count,
      prev: input.prev,
      words: input.words,
      reply: own(input, "reply") ?? null,
      seen: runPlaceArguments(input.seen),
      log: logPlaceArguments(input.log),
      at: input.at,
      mentions: [...(own(input, "mentions") ?? [])],
    };
    return result(sealOn(this, "talk.seal_message", args), (results) => ({
      id: bytes(results.id),
      envelope: bytes(results.envelope),
      hash: bytes(results.hash),
    }));
  }

  /** Opens a message the chat holds as `from`'s with this `id` (rule 379). `card` is the talk card it was signed under, from the chat's log, and
   * `chatCardGood` says whether it still was its sender's. `wrong_recipient` when no key set of the epoch was made or opened here; the
   * envelope's codes; `invalid_object`; `wrong_chat` for one that says it belongs elsewhere; `unknown_key`; and `bad_signature`. `signed` is the
   * signed message a report carries. */
  openMessage(input: {
    readonly chat: string;
    readonly epoch: number;
    readonly from: Uint8Array;
    readonly id: Uint8Array;
    readonly envelope: Uint8Array;
    readonly card: Uint8Array;
  }): Result<{ readonly message: ChatMessage; readonly signed: Uint8Array; readonly hash: Uint8Array }> {
    const { chat, epoch, from, id, envelope, card } = input;
    return result(callOn(this, "talk.open_message", { chat, epoch, from, id, envelope, card }), (results) => ({
      message: chatMessage(results.message),
      signed: bytes(results.signed),
      hash: bytes(results.hash),
    }));
  }

  /** Takes back one of this person's own messages (rule 380). */
  makeRemoval(input: NewestTalkCard & { readonly chat: string; readonly id: Uint8Array; readonly at: number }): Result<{ readonly removal: Uint8Array }> {
    const args = { ...newestCard(this, input), chat: input.chat, id: input.id, at: input.at };
    return result(callOn(this, "talk.make_removal", args), (results) => ({ removal: bytes(results.removal) }));
  }

  /** The entries that put a card in a chat's log (rule 381), to send together and in order: more than one when the line doesn't fit in one.
   * `brings` is null for this account's own newest card, or the other person's, which the caller checked with `verifyTalkCard`. `line` has the
   * statements of whoever the entry is about after the last one their entries carry, `log` the newest entry, and `cut` where what their card
   * before signed ends. `other`, with this account's own alone, is the first id of the other person's line as this device checked it. */
  makeCardEntries(
    input: NewestTalkCard & {
      readonly chat: string;
      readonly log: ChatLogPlace;
      readonly brings: Uint8Array | null;
      readonly line: readonly Uint8Array[];
      readonly cut: ChatRunPlace;
      readonly other?: Uint8Array;
      readonly at: number;
    },
  ): Result<{ readonly entries: readonly Uint8Array[] }> {
    const args = {
      ...newestCard(this, input),
      chat: input.chat,
      log: logPlaceArguments(input.log),
      brings: required(input, "brings", "the other person's talk card, or null for this account's own"),
      line: [...input.line],
      cut: runPlaceArguments(input.cut),
      other: own(input, "other") ?? null,
      at: input.at,
    };
    return result(callOn(this, "talk.make_entries", args), (results) => ({ entries: list(results.entries).map(bytes) }));
  }

  /** The alert one receiver's phone may show for a message (rule 382): the message's `id` and `words`, of which it takes the first, sealed to
   * `to`, the receiver's newest talk card, and always 2304 bytes. */
  makeAlert(
    input: NewestTalkCard & {
      readonly chat: string;
      readonly id: Uint8Array;
      readonly words: string;
      readonly to: Uint8Array;
      readonly at: number;
    },
  ): Result<{ readonly alert: Uint8Array }> {
    const args = { ...newestCard(this, input), chat: input.chat, id: input.id, words: input.words, to: input.to, at: input.at };
    return result(callOn(this, "talk.make_alert", args), (results) => ({ alert: bytes(results.alert) }));
  }

  /** A group's alert (rules 382 and 388; the chats spec, rule 50): the body once, and a part for each of `to`, every member the message's set is
   * for but the sender, each their newest talk card, checked by the caller. The parts come in the order of `to`, each with its account, and each
   * makes an alert of 2304 bytes with the body; the words are cut until every one does. `wrong_chat` for a chat that isn't a group's,
   * `wrong_account` for the sender's own card among `to`, `invalid_object` for someone there twice, `too_large` for more than 19. */
  makeGroupAlert(
    input: NewestTalkCard & {
      readonly chat: string;
      readonly id: Uint8Array;
      readonly words: string;
      readonly to: readonly Uint8Array[];
      readonly at: number;
    },
  ): Result<{ readonly body: Uint8Array; readonly parts: readonly { readonly account: Uint8Array; readonly part: Uint8Array }[] }> {
    const args = { ...newestCard(this, input), chat: input.chat, id: input.id, words: input.words, to: [...input.to], at: input.at };
    return result(callOn(this, "talk.make_group_alert", args), (results) => ({
      body: bytes(results.body),
      parts: list(results.parts).map((each) => {
        const part = map(each);
        return { account: bytes(part.account), part: bytes(part.part) };
      }),
    }));
  }

  /** The alert secret for the phone's notification code (rules 374 and 382), sealed with `people` to `alertPk`, the P-256 key that code holds:
   * the one form it leaves the core in. The phone opens alerts with it and no message. Each of `people` is a contact as this device checked them
   * itself: their identity key and the number of their newest card, never one an alert brought. `invalid_object` for someone who is there twice
   * or a name no contact card has; `too_large` for more than 1000; `invalid_key` for the key. */
  sealAlertKeys(
    input: NewestTalkCard & {
      readonly alertPk: Uint8Array;
      readonly people: readonly AlertPerson[];
      /** At most 50 groups (rule 388); `too_large` past them, or for an item past 393216 bytes, which the app answers by leaving out the
       * members of the groups least recently active first. */
      readonly groups?: readonly AlertGroup[];
    },
  ): Result<{ readonly sealed: Uint8Array }> {
    const people = input.people.map(({ account, identity, rotations, n, name }) => ({ account, identity, rotations, n, name }));
    const groups = (own(input, "groups") ?? []).map(({ chat, name, members }) => ({
      chat,
      name,
      members: members.map(({ account, known, name: given }) => ({
        account,
        identity: known?.identity ?? null,
        rotations: known?.rotations ?? null,
        n: known?.n ?? null,
        name: given ?? null,
      })),
    }));
    const args = { ...newestCard(this, input), alertPk: input.alertPk, people, groups };
    return result(callOn(this, "talk.seal_alert_keys", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** A talk wrap of these keys' talk secret for `device`, a web entry of `chain`'s last head whose `until` is after `now` (crypto objects spec,
   * rule 389): sealed to the recipient that head lists for it, holding the talk secret alone. `newest` is the account's newest talk card the
   * device has: `stale_bundle` while its `head` is past `chain`'s last head, as that chain may still list a browser a newer head dropped (the
   * device fetches the chain again first), and `stale_card` for keys of a newer number than that card's. `verifyOwnTalkCard`'s codes for it,
   * `wrong_device` for an id that isn't such an entry, `wrong_account` for another account's chain. The caller posts one only for a browser whose
   * `device` record says `talk` and that it doesn't know to be retired. A full device's handle on a native instance alone: a web device's wraps
   * nothing. */
  sealWrap(input: NewestTalkCard & { readonly device: Uint8Array; readonly now: number }): Result<{ readonly envelope: Uint8Array }> {
    const args = { ...newestCard(this, input), device: input.device, now: input.now };
    return result(callOn(this, "talk.seal_wrap", args), (results) => ({ envelope: bytes(results.envelope) }));
  }

  /** Makes a group (crypto objects spec, rules 384 and 387): this account's own card entries from its `line`, then `make` with the hash of the
   * group's `name` and the person's own name `me`, sealed under epoch 1, and the key set of epoch 1, sealed to this card alone, whose secret it
   * keeps. Both salts are drawn here and given back, so later sets carry the names forward. `chat` is `g.` and 16 random bytes. */
  makeGroup(
    input: NewestTalkCard & { readonly chat: string; readonly line: readonly Uint8Array[]; readonly name: string; readonly me: string; readonly at: number },
  ): Result<{ readonly entries: readonly Uint8Array[]; readonly set: Uint8Array; readonly salt: Uint8Array; readonly meSalt: Uint8Array }> {
    const args = { ...newestCard(this, input), chat: input.chat, line: [...input.line], name: input.name, me: input.me, at: input.at };
    return result(callOn(this, "talk.make_group", args), (results) => ({
      entries: list(results.entries).map(bytes),
      set: bytes(results.set),
      salt: bytes(results.salt),
      meSalt: bytes(results.meSalt),
    }));
  }

  /** A member entry but `make` (rule 384), at the time of the chat's object's clock (the chats spec, rule 39). `of` is whom it is about: this
   * account for its own kinds. An `invite` takes `epoch`, the group's newest, whose secret is kept here; `first`, the first id the person's pin
   * has; `card`, the card of theirs the log holds once the invite is in; and `group`, the group's name with its salt, which it must give, and its
   * entry's number. A
   * `rename` takes `group` with the new name and no salt; a `join` takes `me` and `invite`, whose join key `openInvite` kept here; a `name`
   * takes `me` and `epoch`. A new name's salt is drawn here and given back as `salt`. */
  makeMemberEntry(
    input: NewestTalkCard & {
      readonly chat: string;
      readonly log: ChatLogPlace;
      readonly kind: "invite" | "join" | "decline" | "leave" | "remove" | "admin" | "rename" | "name";
      readonly of: Uint8Array;
      readonly epoch?: number;
      readonly first?: Uint8Array;
      readonly card?: Uint8Array;
      readonly group?: { readonly name: string; readonly salt?: Uint8Array; readonly n: number };
      readonly me?: string;
      readonly invite?: number;
      readonly at: number;
    },
  ): Result<{ readonly entry: Uint8Array; readonly salt: Uint8Array | null }> {
    const group = own(input, "group");
    const args = {
      ...newestCard(this, input),
      chat: input.chat,
      log: logPlaceArguments(input.log),
      kind: input.kind,
      of: input.of,
      epoch: own(input, "epoch") ?? null,
      first: own(input, "first") ?? null,
      card: own(input, "card") ?? null,
      group: group === undefined ? null : { name: group.name, salt: group.salt ?? null, n: group.n },
      me: own(input, "me") ?? null,
      invite: own(input, "invite") ?? null,
      at: input.at,
    };
    return result(callOn(this, "talk.make_member_entry", args), (results) => ({
      entry: bytes(results.entry),
      salt: results.salt === null ? null : bytes(results.salt),
    }));
  }

  /** Opens the box of an invite of this person (rule 387): the group's name, held to `named`, the hash of the newest `make` or `rename` before
   * the invite. It keeps the invite's join key, which a `join` seals the person's own name to: up to 50, the oldest dropped first, so past 50 open
   * invites at once an older one is opened again before its join (a join without its key is `wrong_recipient`). The box's codes;
   * `invalid_object`; `wrong_name`. */
  openInvite(input: { readonly chat: string; readonly invite: number; readonly box: Uint8Array; readonly named: GroupHash }): Result<GroupName> {
    const args = { chat: input.chat, invite: input.invite, box: input.box, named: { n: input.named.n, named: input.named.hash } };
    return result(callOn(this, "talk.open_invite", args), (results) => groupName(results));
  }

  /** Opens a group's key set's names (rule 387) with the secret of its epoch, kept here, each held to its hash in the log: `named` the group's
   * newest `make` or `rename` at the entry the set names, `people` each member's newest `make`, `join` or `name` there. `card` is the set's
   * maker's, from the log, and only names of the set's own `to` count. `checkChatKeySet`'s codes; `wrong_recipient` for an epoch not kept here;
   * the envelope's codes; `invalid_object`; and `wrong_name`. */
  openGroupName(input: {
    readonly chat: string;
    readonly epoch: number;
    readonly set: Uint8Array;
    readonly card: Uint8Array;
    readonly named: GroupHash;
    readonly people: readonly { readonly account: Uint8Array; readonly name: GroupHash }[];
  }): Result<GroupNames> {
    const people = input.people.map(({ account, name }) => ({ account, n: name.n, me: name.hash }));
    const args = { chat: input.chat, epoch: input.epoch, set: input.set, card: input.card, named: { n: input.named.n, named: input.named.hash }, people };
    return result(callOn(this, "talk.open_group_name", args), (results) => ({
      ...groupName(results),
      people: list(results.people).map((one) => ({ ...groupName(map(one)), account: bytes(map(one).account) })),
    }));
  }

  /** Opens the name a member gave themselves in their entry `n` about `account` (rule 387), held to that entry's `me`: under epoch `epoch`'s
   * secret for a `make` (epoch 1) and a `name`, or for a `join` under the join key of its `invite`, whose epoch `epoch` is. */
  openMemberName(input: {
    readonly chat: string;
    readonly account: Uint8Array;
    readonly n: number;
    readonly sealed: Uint8Array;
    readonly me: Uint8Array;
    readonly epoch: number;
    readonly invite?: number;
  }): Result<{ readonly name: string; readonly salt: Uint8Array }> {
    const { chat, account, n, sealed, me, epoch } = input;
    const args = { chat, account, n, sealed, me, epoch, invite: own(input, "invite") ?? null };
    return result(callOn(this, "talk.open_member_name", args), (results) => ({ name: text(results.name), salt: bytes(results.salt) }));
  }
}

function groupName(results: TapeMap): GroupName {
  return { name: text(results.name), salt: bytes(results.salt), n: number(results.n) };
}

function groupNamesArguments(names: GroupNames): TapeMap {
  const people = names.people.map(({ account, name, salt, n }) => ({ account, name, salt, n }));
  return { name: names.name, salt: names.salt, n: names.n, people };
}

/** A head that changes the trusted set, held in the instance until its line statement is signed (crypto objects spec, rule 357). Dropping
 * it drops the head: nothing was posted, so nothing changed. */
export class LineAct extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "line_act");
    Object.seal(this);
  }
}

/** A rotation a device made (rule 340): the head, signed by the identity it replaces; on an account that has a line, its `handoff` and
 * the card of the `peers` rotation epoch, to post with the head in one request; the new ARK's `wrap`; new `words` when the rotation made
 * them, to show once; and the device as the head lists it, holding the new ARK. */
export interface RotationMade {
  readonly head: Uint8Array;
  readonly handoff: Uint8Array | null;
  readonly card: Uint8Array | null;
  readonly wrap: Uint8Array | null;
  readonly words: string | null;
  readonly device: PlatformDevice;
}

function rotationMade(device: PlatformDevice, results: TapeMap): RotationMade {
  return {
    head: bytes(results.head),
    handoff: orNull(results.handoff, bytes),
    card: orNull(results.card, bytes),
    wrap: orNull(results.wrap, bytes),
    words: orNull(results.words, text),
    device: new PlatformDevice(linkOf(device), number(results.device)),
  };
}

/** A web entry's device (crypto objects spec, rules 246 and 253), held in the instance: the recipient secret its pairing made and the secret of each
 * epoch of the scopes the approver gave it (`vault` among them), never the account key. No call returns a secret. Dropping it wipes them. */
export class WebDevice extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "web_device");
    Object.seal(this);
  }

  /** Everything this device keeps, sealed for its key page's storage (crypto objects spec, rule 252): the recipient secret under `unlock`, a `vault`
   * scope's secret under `vault`, every other scope's under `unlock`, from the two keys `restKey` made for this device's id with purposes
   * `unlock` and `vault`. Nothing in the result is a secret. `wrong_device` for a key of another device, `invalid_key` for a key of the wrong purpose. */
  sealRest(input: {
    readonly unlock: RestKey;
    readonly vault: RestKey;
  }): Result<{ readonly recipient: Uint8Array; readonly scopes: readonly SealedWebScope[] }> {
    const link = linkOf(this);
    const args = { unlock: handleOf(input.unlock, link), vault: handleOf(input.vault, link) };
    return result(callOn(this, "web_device.seal_rest", args), (results) => ({
      recipient: bytes(results.recipient),
      scopes: list(results.scopes).map((value) => {
        const held = map(value);
        return { scope: text(held.scope), epoch: number(held.epoch), sealed: bytes(held.sealed) };
      }),
    }));
  }

  /** Opens a scope wrap the backend served for this device (rule 256) and keeps the secret it carries, checked against the epoch entry the chain's
   * last head lists: `key_mismatch` for a wrap the backend made up (the caller fetches the chain once more, rule 66), `scope_not_granted`,
   * `wrong_context`, `wrong_recipient`. No secret is returned. */
  openScopeWrap(input: { readonly chain: BundleChain; readonly scope: string; readonly epoch: number; readonly envelope: Uint8Array }): Result<ScopeEpoch> {
    const args = { chain: chainOf(this, input.chain), scope: input.scope, epoch: input.epoch, envelope: input.envelope };
    return result(callOn(this, "web_device.open_scope_wrap", args), (results) => ({ scope: text(results.scope), epoch: number(results.epoch) }));
  }

  /** Opens a talk wrap the backend served for this device (crypto objects spec, change `web-talk`, rule 389): the talk secret of the talk record
   * of `rotations` and `n`, behind a web device's talk handle, with its number and the `pk` and `spk` it gives. The context is this device's own
   * account and id. That it opens proves nothing of who wrapped it: the handle signs and seals only under a card the identity key signed for
   * its keys, which each such call checks. `wrong_context` for another device's, account's or number's wrap, `wrong_recipient`,
   * `invalid_object` for a payload that isn't the talk secret alone. No secret is returned. */
  openTalkWrap(input: {
    readonly rotations: number;
    readonly n: number;
    readonly envelope: Uint8Array;
  }): Result<{ readonly keys: WebTalkKeys; readonly talk: Talk }> {
    const args = { rotations: input.rotations, n: input.n, envelope: input.envelope };
    return result(callOn(this, "web_device.open_talk_wrap", args), (results) => ({
      keys: webTalkKeys(results),
      talk: new Talk(linkOf(this), number(results.handle)),
    }));
  }

  /** The talk secret behind `talk`, sealed for the key page's storage (rule 390) under `rest`, this device's key of the purpose `talk`, bound to
   * the device and the record's number. Nothing in the result is a secret. `invalid_key` for a key of another purpose, `wrong_device` for
   * another device's. */
  sealTalkRest(input: { readonly talk: Talk; readonly rest: RestKey }): Result<{ readonly sealed: Uint8Array }> {
    const link = linkOf(this);
    const args = { talk: handleOf(input.talk, link), rest: handleOf(input.rest, link) };
    return result(callOn(this, "web_device.seal_talk_rest", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** Opens what `sealTalkRest` sealed for the record of `rotations` and `n`, with this device's key of the purpose `talk`: a web device's talk
   * handle, as `openTalkWrap` gives one. `open_failed` for a seal of another number, device, purpose or PRF output. */
  openTalkRest(input: {
    readonly rest: RestKey;
    readonly rotations: number;
    readonly n: number;
    readonly sealed: Uint8Array;
  }): Result<{ readonly keys: WebTalkKeys; readonly talk: Talk }> {
    const args = { rest: handleOf(input.rest, linkOf(this)), rotations: input.rotations, n: input.n, sealed: input.sealed };
    return result(callOn(this, "web_device.open_talk_rest", args), (results) => ({
      keys: webTalkKeys(results),
      talk: new Talk(linkOf(this), number(results.handle)),
    }));
  }

  /** `plaintext` sealed for `slot` of the browser's store of chats (crypto objects spec, rule 199; the client protocol's rule 1176): a device-cache
   * envelope, authenticated, to the current epoch of `vault` by `now` on `chain`, the page's own verified chain, with this device's own id as its
   * `device`. The phone seals its own store's envelopes the same way. `malformed` for a slot that isn't 1 to 226 printable ASCII characters
   * other than space, `wrong_account` for another account's chain, `wrong_recipient` for a current `vault` epoch this device doesn't hold. The key
   * page's module alone (`sylo_crypto_key_page.wasm`), with `openChats`: on the Workers' release module the call throws, as it has no such
   * operation. */
  sealChats(input: { readonly chain: BundleChain; readonly slot: string; readonly plaintext: Uint8Array; readonly now: number }): Result<{
    readonly sealed: Uint8Array;
  }> {
    const args = { chain: chainOf(this, input.chain), slot: input.slot, plaintext: input.plaintext, now: input.now };
    return result(callOn(this, "web_device.seal_chats", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** What `sealChats` sealed for `slot`, opened with this device's secret of the `vault` epoch the chain's last head lists for it, authentication
   * required. `wrong_context` for another slot's, another device's or another use's envelope; `wrong_recipient` for another account's, or an
   * epoch the head no longer lists or this device doesn't hold; `not_authenticated`; `open_failed`. */
  openChats(input: { readonly chain: BundleChain; readonly slot: string; readonly envelope: Uint8Array }): Result<{ readonly plaintext: Uint8Array }> {
    const args = { chain: chainOf(this, input.chain), slot: input.slot, envelope: input.envelope };
    return result(callOn(this, "web_device.open_chats", args), (results) => ({ plaintext: bytes(results.plaintext) }));
  }

  /** The scope epochs this device holds, in scope order. No secret. */
  epochs(): readonly ScopeEpoch[] {
    return scopeList(mustOn(this, "web_device.epochs", {}).scopes);
  }

  /** A vault record's labels (rules 142 and 195), as `device.openLoginLabels` gives them: a login's or a never-fill item's, never the password or
   * note, which are wiped inside the core. A seed's labels are `openOtpLabels`. `invalid_object` for any other kind. */
  openLoginLabels(input: VaultOpenInput): Result<{ readonly labels: VaultLabels }> {
    const seen = required(input, "seen", "the highest version of the record the device met, or null");
    const args = { chain: chainOf(this, input.chain), kind: input.kind, id: input.id, version: input.version, seen, envelope: input.envelope };
    return result(callOn(this, "web_device.open_login_labels", args), (results) => ({ labels: vaultLabels(results.labels) }));
  }

  /** A lock's vault item (rule 303), opened whole for the key page, which seals `ls` again under the `locked` key and keeps nothing else of it. It
   * opens a record of the kind `lock` and no other: `invalid_object` for any other kind, before anything is opened, so a login's password, a
   * card or a seed never comes back through it (rule 142). Otherwise `openVault`'s refusals. The caller wipes `ls` once sealed again. */
  openLockItem(input: VaultOpenInput): Result<{ readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array }> {
    const seen = required(input, "seen", "the highest version of the record the device met, or null");
    const args = { chain: chainOf(this, input.chain), kind: input.kind, id: input.id, version: input.version, seen, envelope: input.envelope };
    return result(callOn(this, "web_device.open_lock_item", args), (results) => ({
      lock: bytes(results.lock),
      kid: bytes(results.kid),
      ls: bytes(results.ls),
    }));
  }

  /** A seed's labels (rule 179), never its secret. */
  openOtpLabels(input: SeedOpenInput): Result<{ readonly labels: SeedLabels }> {
    const seen = required(input, "seen", "the highest version of the record the device met, or null");
    const args = { chain: chainOf(this, input.chain), id: input.id, version: input.version, seen, envelope: input.envelope };
    return result(callOn(this, "web_device.open_otp_labels", args), (results) => ({ labels: seedLabels(results.labels) }));
  }

  /** A saved login sealed for one fill with its allowance, straight from its record (rules 126, 143 and 183): exactly what `device.sealLoginFill`
   * seals, opened and sealed inside the core. */
  sealLoginFill(input: VaultFillInput): Result<{ readonly sealed: Uint8Array }> {
    const seen = required(input, "seen", "the highest version of the record the device met, or null");
    const args = {
      chain: chainOf(this, input.chain),
      id: input.id,
      version: input.version,
      seen,
      envelope: input.envelope,
      key: input.key,
      run: input.run,
      fill: input.fill,
      field: input.field,
      origin: input.origin,
      top: input.top,
      exp: input.exp,
      now: input.now,
    };
    return result(callOn(this, "web_device.seal_login_fill", args), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** A seed's code sealed for one fill (rules 177 and 178) at the device's own clock `now`, as `device.sealOtpFill` seals one. */
  sealOtpFill(input: SeedFillInput): Result<{ readonly sealed: Uint8Array }> {
    const seen = required(input, "seen", "the highest version of the record the device met, or null");
    const args = {
      chain: chainOf(this, input.chain),
      id: input.id,
      version: input.version,
      seen,
      envelope: input.envelope,
      key: input.key,
      run: input.run,
      fill: input.fill,
      field: input.field,
      origin: input.origin,
      top: input.top,
      now: input.now,
    };
    return result(callOn(this, "web_device.seal_otp_fill", args), (results) => ({ sealed: bytes(results.sealed) }));
  }
}

/** One scope epoch's secret of a web device, sealed for its key page's storage (crypto objects spec, rule 252): safe to keep in the page's own
 * origin, and only the passkey's PRF output opens it. */
export interface SealedWebScope extends ScopeEpoch {
  readonly sealed: Uint8Array;
}

/** The public half of a fill key and what it names (crypto objects spec, rule 125). */
interface FillKeyMade {
  readonly key: Uint8Array;
  readonly id: Uint8Array;
  readonly kid: Uint8Array;
  readonly run: string;
  readonly start: string;
}

/** The browser box filler's one-time key for one browser task in one start of the box (crypto objects spec, rule 125), held in the instance:
 * its secret never leaves it. Dropping it, when the task's fills end or the box stops, wipes the secret. */
export class FillKey extends Held {
  readonly #made: FillKeyMade;

  constructor(link: Link, handle: number, made: FillKeyMade) {
    super(link, handle, "fill_key");
    this.#made = made;
    Object.seal(this);
  }

  /** The fill key object's bytes, which the box offers and the devices seal to; a copy at each read. */
  get key(): Uint8Array {
    return this.#made.key.slice();
  }

  /** The fill key object's id, which a fill and its context name; a copy at each read. */
  get id(): Uint8Array {
    return this.#made.id.slice();
  }

  /** The key id a seal to it names; a copy at each read. */
  get kid(): Uint8Array {
    return this.#made.kid.slice();
  }

  /** The browser task's run it was made for. */
  get run(): string {
    return this.#made.run;
  }

  /** The box's start it was made in. */
  get start(): string {
    return this.#made.start;
  }

  /** An extension's signed fill key, first step (rule 205): the body the core makes from this key, the account, the hands grant's id, the grant's
   * session key (`browser`, 65 bytes) and `exp` (when the signed key ends), and the message the extension's WebCrypto key signs with that
   * session key. Finish it with `SyloCrypto.finishHostFillKey`. */
  prepareHostKey(input: { readonly account: Uint8Array; readonly grant: Uint8Array; readonly browser: Uint8Array; readonly exp: number }): Result<Prepared> {
    const args = { account: input.account, grant: input.grant, browser: input.browser, exp: input.exp };
    return result(callOn(this, "host_fill_key.prepare", args), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** Opens a seal for one fill (rule 128): the fill the box made for the request (16 bytes), the kind of field it will type in, the origins of
   * that field's frame and of the top-level page as the box reads them now, and the box's clock. Refuses, in this order: the envelope's
   * codes (`wrong_recipient` for a seal to another key, `wrong_context` for another fill or key), the fill's decoding, `wrong_fill`,
   * `expired`, `wrong_origin`, `wrong_kind`. What it gives is for the one call that types it: keep none of it. */
  openFill(input: {
    readonly fill: Uint8Array;
    readonly field: FillField;
    readonly origin: string;
    readonly top: string;
    readonly now: number;
    readonly sealed: Uint8Array;
  }): Result<OpenedFill> {
    const args = { fill: input.fill, field: input.field, origin: input.origin, top: input.top, now: input.now, sealed: input.sealed };
    return result(callOn(this, "fill.open", args), openedFill);
  }
}

/** One end of a sealed view (crypto objects spec, rules 207 to 212, 214 and 215), held in the instance: the one-time key, the two directions' keys and their
 * counters never leave it. Dropping it wipes them. */
export class SealedView extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "view");
    Object.seal(this);
  }

  /** The device's signed offer, kept by the view: `invalid_object` for an offer that carries another key than this view's. */
  offered(offer: Uint8Array): Result<object> {
    return result(callOn(this, "view.offered", { offer }), () => ({}));
  }

  /** The web side's offer, first step (crypto objects spec, rule 287): the body of a `view-offer` under the web grant `grant` (the signed intent this
   * browser holds, which must say `view`), `session` its session public key, for this view's one-time key, and the message the session key signs. The
   * session key signs only a `message` this returned. `wrong_audience` for a grant that isn't a web grant or doesn't say `view`, `wrong_account`,
   * `unknown_key` for a grant naming another session key than `session`, `expired` for one past its end at `at`, `invalid_object` for an offer
   * that lasts none or more than two minutes. Finish with `offerFinish`. */
  offerPrepare(input: {
    readonly grant: Uint8Array;
    readonly session: Uint8Array;
    readonly account: Uint8Array;
    readonly view: string;
    readonly run: string;
    readonly at: number;
    readonly exp: number;
  }): Result<{ readonly body: Uint8Array; readonly message: Uint8Array }> {
    return result(callOn(this, "view.offer_prepare", { ...input }), (results) => ({ body: bytes(results.body), message: bytes(results.message) }));
  }

  /** The web side's offer, last step: the offer from the session key's signature (r and s from WebCrypto, or DER) over the message `offerPrepare`
   * gave, checked under the session key; the view keeps it, and its bytes go to the extension through the edge. `bad_signature` for another key's. */
  offerFinish(signature: Uint8Array): Result<{ readonly offer: Uint8Array }> {
    return result(callOn(this, "view.offer_finish", { signature }), (results) => ({ offer: bytes(results.offer) }));
  }

  /** The device's last step: the extension's reply checked against the offer and the session key this view began with, and the keys derived.
   * `wrong_request` for a reply to another offer, `unknown_key` for another key's, `bad_signature`. */
  establish(input: { readonly reply: Uint8Array }): Result<object> {
    return result(callOn(this, "view.establish", { reply: input.reply }), () => ({}));
  }

  /** The extension's second step: the reply, from the session key's signature (r and s from WebCrypto, or DER) over the message `acceptView`
   * gave; the keys are derived. */
  finishReply(signature: Uint8Array): Result<{ readonly reply: Uint8Array }> {
    return result(callOn(this, "view.finish_reply", { signature }), (results) => ({ reply: bytes(results.reply) }));
  }

  /** Seals the next message of this end's direction: its counter, the payload's ciphertext and tag. */
  seal(payload: Uint8Array): Result<{ readonly message: Uint8Array }> {
    return result(callOn(this, "view.seal", { payload }), (results) => ({ message: bytes(results.message) }));
  }

  /** Opens the other end's next message: `out_of_order` for a counter that isn't the next, `open_failed` for a changed message. */
  open(message: Uint8Array): Result<{ readonly payload: Uint8Array }> {
    return result(callOn(this, "view.open", { message }), (results) => ({ payload: bytes(results.payload) }));
  }
}

/** One open recording part (crypto objects spec, rules 170 and 171), held in the instance: its key never leaves it, and each segment takes
 * the next index. Dropping it, when the call's stream stops, wipes the key. */
export class RecordingPart extends Held {
  readonly #part: Uint8Array;

  constructor(link: Link, handle: number, part: Uint8Array) {
    super(link, handle, "recording_part");
    this.#part = part;
    Object.seal(this);
  }

  /** The part's id, which the call's record names it by; a copy at each read. */
  get part(): Uint8Array {
    return this.#part.slice();
  }

  /** Seals the next stretch of audio, 1 to 131072 bytes, as the part's next segment (rule 171): its bytes, to store after the header and
   * the segments before it, and its index. `invalid_object` for audio of no bytes or more, which takes no index. */
  seal(audio: Uint8Array): Result<{ readonly segment: Uint8Array; readonly index: number }> {
    return result(sealOn(this, "recording.seal", { audio }), (results) => ({ segment: bytes(results.segment), index: number(results.index) }));
  }
}

/** One backup being written (crypto objects spec, rules 231 and 232), held in the instance: its content key never leaves it, each segment
 * takes the next index, and the key is wiped once the last is sealed. Dropping it wipes the key too. */
/** A home channel's initiator between its two handshake messages (crypto objects spec, rule 272). Its secrets stay in the instance and go
 * at `finish`, whatever its outcome, or when it drops. */
export class HomeInitiator extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "home_channel");
    Object.seal(this);
  }

  /** Reads message 2 and finishes the handshake: the open channel and its hash, which the channel proof signs (rule 273). The initiator is
   * used up either way. */
  finish(message: Uint8Array): Result<{ readonly channel: HomeChannel; readonly hash: Uint8Array }> {
    const link = linkOf(this);
    const outcome = callOn(this, "home_channel.finish", { message });
    holding(this).dropped = true;
    return result(outcome, (results) => ({ channel: new HomeChannel(link, number(results.handle), bytes(results.hash)), hash: bytes(results.hash) }));
  }
}

/** An open home channel, from either end (crypto objects spec, rule 275): its keys stay in the instance, rekeyed every 2^20 messages. Any
 * refusal ends it and wipes its keys, as dropping it does; a channel lasts at most 24 hours, after which the initiator opens a new one. */
export class HomeChannel extends Held {
  readonly #hash: Uint8Array;

  constructor(link: Link, handle: number, hash: Uint8Array) {
    super(link, handle, "home_channel");
    this.#hash = hash;
    Object.seal(this);
  }

  /** The channel hash, which the initiator's channel proof signs; a copy at each read. */
  get hash(): Uint8Array {
    return this.#hash.slice();
  }

  /** Seals the next message this end sends: at most 65519 bytes (`too_large`). A refusal ends the channel. */
  seal(plaintext: Uint8Array): Result<{ readonly message: Uint8Array }> {
    const outcome = sealOn(this, "home_channel.seal", { plaintext });
    if (!outcome.ok) {
      holding(this).dropped = true;
    }
    return result(outcome, (results) => ({ message: bytes(results.message) }));
  }

  /** Opens the next message from the other end, in order: one repeated, dropped, reordered or changed is `open_failed`. A refusal ends the
   * channel. */
  open(message: Uint8Array): Result<{ readonly plaintext: Uint8Array }> {
    const outcome = callOn(this, "home_channel.open", { message });
    if (!outcome.ok) {
      holding(this).dropped = true;
    }
    return result(outcome, (results) => ({ plaintext: bytes(results.plaintext) }));
  }
}

/** The logins a vault holds, opened in the instance a few at a time (`holdLogins`) for an import to compare rows with (crypto objects spec, rule
 * 194), so a vault of any size reaches an import in calls of the size of one. What each holds stays in the instance, wiped when this is dropped.
 * It is **consumed** by the import that names it, whatever comes of it: it serves that one import, and is gone. It is bound to the device and the
 * account's chain that held it, and the core bounds its size and its age (10 minutes). Drop it if no import comes. */
export class HeldLogins extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "held");
    Object.seal(this);
  }
}

/** A package's file list being read in pieces or made from pages of files (crypto objects spec, rule 298), behind a handle only this module
 * holds: the call that ends it, or the opening that names it, consumes it. */
class FileListWork extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "file_list");
    Object.seal(this);
  }
}

/** A file list's entries as a call gives them. */
function fileEntries(value: TapeValue | undefined): PackageFile[] {
  return list(value).map((entry) => {
    const file = map(entry);
    return { hash: bytes(file.hash), size: number(file.size) };
  });
}

/** `data` given to a reader of a file list in pieces of half the call cap (rule 298), and the entries the pieces gave, which are the list's
 * only once a call ending the reader passes. The reader is the caller's to end; it is ended here when a piece throws. */
function readFileList(link: Link, data: Uint8Array): { readonly reader: FileListWork; readonly files: readonly PackageFile[] } {
  const reader = new FileListWork(link, number(must("package.file_list_reader", link.call("package.file_list_reader", {})).handle));
  const files: PackageFile[] = [];
  const budget = holdBudget(link);
  try {
    for (let at = 0; at < data.length; at += budget) {
      files.push(...fileEntries(mustOn(reader, "file_list_read.piece", { bytes: data.subarray(at, at + budget) }).files));
    }
  } catch (error) {
    endSet(reader);
    throw error;
  }
  return { reader, files };
}

/** What a file's entry takes of a call: its hash and size, with room for the tape's own framing. */
function fileBytes(file: PackageFile): number {
  return file.hash.length + 64;
}

/** A file list made from `files` given in pages of half the call cap (rule 298): the same list as all of them in one call would give. */
function makeFileList(link: Link, files: readonly PackageFile[]): Result<PackageFileList> {
  const writer = new FileListWork(link, number(must("package.file_list_writer", link.call("package.file_list_writer", {})).handle));
  const budget = holdBudget(link);
  let outcome: Outcome | undefined;
  try {
    for (let from = 0; from < files.length && outcome === undefined; ) {
      const to = chunkEnd(files, from, budget, fileBytes);
      const added = callOn(writer, "file_list_write.add", { files: files.slice(from, to).map((file) => ({ hash: file.hash, size: file.size })) });
      outcome = added.ok ? undefined : added;
      from = to;
    }
    outcome ??= callOn(writer, "file_list_write.end", {});
  } finally {
    endSet(writer);
  }
  return result(outcome, (results) => ({
    bytes: bytes(results.bytes),
    count: number(results.count),
    size: number(results.size),
    hash: bytes(results.hash),
  }));
}

/** A restore's records and blobs, held in the instance a few at a time by `verifyHandoff` for the core's check of the hand-off: each record as its
 * address and its envelope's digest. The same facility as `HeldLogins`, consumed by the check that names it. */
class HeldHandoff extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "held");
    Object.seal(this);
  }
}

export class BackupSealer extends Held {
  readonly #backup: Uint8Array;

  constructor(link: Link, handle: number, backup: Uint8Array) {
    super(link, handle, "backup_sealer");
    this.#backup = backup;
    Object.seal(this);
  }

  /** The backup's id, which the person's Sylo's record of it names; a copy at each read. */
  get backup(): Uint8Array {
    return this.#backup.slice();
  }

  /** Seals the archive's next stretch, 1 to 1048576 bytes, as a segment that isn't the last: its bytes, to store after the header and the
   * segments before it, and its index. `invalid_object` for no bytes or more, which takes no index. */
  seal(data: Uint8Array): Result<{ readonly segment: Uint8Array; readonly index: number }> {
    return result(sealOn(this, "backup.seal", { data }), (results) => ({ segment: bytes(results.segment), index: number(results.index) }));
  }

  /** Seals the archive's last stretch, 0 to 1048576 bytes, as the last segment, marked so a backup cut short is told from a whole one, and
   * drops the sealer, its content key wiped: a later `seal` or `finish` throws. A refused stretch leaves it open. */
  finish(data: Uint8Array): Result<{ readonly segment: Uint8Array; readonly index: number }> {
    const last = result(sealOn(this, "backup.finish", { data }), (results) => ({ segment: bytes(results.segment), index: number(results.index) }));
    if (last.ok) {
      this.drop();
    }
    return last;
  }
}

/** A restore key's public half, as the box sends it to the person's Sylo. */
interface RestoreKeyMade {
  readonly kem: number;
  readonly pk: Uint8Array;
  readonly kid: Uint8Array;
}

/** The box's one-time key for one restore (crypto objects spec, rule 234), held in the instance: its secret never leaves it. Dropping it wipes
 * the secret. */
export class RestoreKey extends Held {
  readonly #made: RestoreKeyMade;

  constructor(link: Link, handle: number, made: RestoreKeyMade) {
    super(link, handle, "restore_key");
    this.#made = made;
    Object.seal(this);
  }

  /** Its KEM id, `32`. */
  get kem(): number {
    return this.#made.kem;
  }

  /** The public key the person's Sylo wraps a backup's key to; a copy at each read. */
  get pk(): Uint8Array {
    return this.#made.pk.slice();
  }

  /** The key id a header wrapped to it names; a copy at each read. */
  get kid(): Uint8Array {
    return this.#made.kid.slice();
  }

  /** Opens the header the person's Sylo wrapped again for this key (rule 236's steps 1 to 4) and gives the opener the backup's bytes then
   * stream through, its own header first. Refuses the header's codes, `wrong_recipient` for a header wrapped to another key (one replayed to
   * a later restore among them), `wrong_context`, `open_failed`. */
  openBackup(input: { readonly header: Uint8Array }): Result<{ readonly backupOpener: BackupOpener; readonly backup: Uint8Array }> {
    return result(callOn(this, "restore_key.open", { header: input.header }), (results) => ({
      backupOpener: new BackupOpener(linkOf(this), number(results.handle), bytes(results.backup)),
      backup: bytes(results.backup),
    }));
  }
}

/** A backup opening as its bytes stream in (crypto objects spec, rule 236), held in the instance with its content key. What `push` gives is
 * the backup's only once `finish` passes; after any refusal, throw all of it away. Dropping it wipes the key. */
export class BackupOpener extends Held {
  readonly #backup: Uint8Array;

  constructor(link: Link, handle: number, backup: Uint8Array) {
    super(link, handle, "backup_opener");
    this.#backup = backup;
    Object.seal(this);
  }

  /** The backup's id; a copy at each read. */
  get backup(): Uint8Array {
    return this.#backup.slice();
  }

  /** Takes the next of the backup's bytes, cut anywhere, and gives the bytes of every segment they complete, in order, with how many segments
   * opened so far and whether the last has. Refuses, as the bytes reach each check: the backup's own header's codes and `wrong_backup` when
   * it isn't the header wrapped for this restore; for a segment `too_large`, `malformed`, `non_canonical`, `invalid_object`, `wrong_backup`,
   * `out_of_order`, `open_failed`; `malformed` for bytes after the last. Once it refuses, every later call refuses the same. */
  push(data: Uint8Array): Result<{ readonly data: Uint8Array; readonly segments: number; readonly ended: boolean }> {
    return result(callOn(this, "backup_open.push", { bytes: data }), (results) => ({
      data: bytes(results.data),
      segments: number(results.segments),
      ended: results.ended === true,
    }));
  }

  /** Says whether the bytes pushed are the whole backup: `malformed` when they end within its header, `truncated` when they end before its
   * last segment does, or the refusal `push` gave. */
  finish(): Result<{ readonly backup: Uint8Array; readonly segments: number }> {
    return result(callOn(this, "backup_open.finish", {}), (results) => ({ backup: bytes(results.backup), segments: number(results.segments) }));
  }
}

/** A package being opened part by part (crypto objects spec, rule 288), held in the instance that checked its manifest, with the content key of
 * the part being given. What `part` gives is the package's only once `finish` passes; after any refusal, throw all of it away, and every later
 * call refuses the same. Dropping it wipes the key. */
export class PackageOpening extends Held {
  readonly #activation: Activation;

  constructor(link: Link, handle: number, activation: Activation) {
    super(link, handle, "package_opening");
    this.#activation = activation;
    Object.seal(this);
  }

  /** Takes the next piece of part `part`, cut anywhere, and gives the data of the segments it completes; `done` once the piece is the part's
   * last byte and the part checked against its entry. Refuses as rule 288 says: `out_of_order` for a part out of its place or given again,
   * `wrong_package` for one past the manifest's list, cut short or given past its size, or of another hash; rule 236's codes; `too_large`. */
  part(input: { readonly chain: BundleChain; readonly part: number; readonly bytes: Uint8Array; readonly now: number }): Result<{
    readonly data: Uint8Array;
    readonly done: boolean;
  }> {
    const link = linkOf(this);
    const args = { activation: handleOf(this.#activation, link), chain: chainOf(this, input.chain), part: input.part, bytes: input.bytes, now: input.now };
    return result(callOn(this, "package_open.part", args), (results) => ({ data: bytes(results.data), done: results.done === true }));
  }

  /** Says the package was given whole: `wrong_package` for a part given short of its size, `truncated` for a part never given, or the refusal
   * `part` gave. */
  finish(): Result<Empty> {
    return result(callOn(this, "package_open.finish", {}), () => ({}));
  }
}

/** The public half of a trace key and its key id (crypto objects spec, rule 144). */
interface TraceKeyMade {
  readonly public: Uint8Array;
  readonly kid: Uint8Array;
}

function traceKeyOf(link: Link, results: TapeMap): TraceKey {
  return new TraceKey(link, number(results.handle), { public: bytes(results.public), kid: bytes(results.kid) });
}

/** The team's trace key (crypto objects spec, rule 144), held in the instance: its secret leaves only through `export`, as the file the team
 * keeps offline. Dropping it wipes the secret. */
export class TraceKey extends Held {
  readonly #public: Uint8Array;
  readonly #kid: Uint8Array;

  constructor(link: Link, handle: number, made: TraceKeyMade) {
    super(link, handle, "trace_key");
    this.#public = made.public;
    this.#kid = made.kid;
    Object.seal(this);
  }

  /** The public key a Sylo seals to; a copy at each read. */
  get public(): Uint8Array {
    return this.#public.slice();
  }

  /** The key id a trace sealed to it names; a copy at each read. */
  get kid(): Uint8Array {
    return this.#kid.slice();
  }

  /** The key as a file for the team to keep, which holds the secret: store it offline and wipe the copy. `importTraceKey` reads it. */
  export(): Uint8Array {
    return bytes(mustOn(this, "trace.export_key", {}).file);
  }

  /** Opens a trace (rule 147) for the account and trace id it names. Refuses, in this order: `invalid_object` for an account or id rule 145
   * refuses; the envelope's decoding codes; `auth_mismatch` for an authenticated envelope; `wrong_recipient` for a trace sealed to another
   * key; `wrong_context` for one sealed for another account or id; `open_failed` for one that doesn't open. */
  open(input: { readonly account: string; readonly id: string; readonly envelope: Uint8Array }): Result<{ readonly plaintext: Uint8Array }> {
    const args = { account: input.account, id: input.id, envelope: input.envelope };
    return result(callOn(this, "trace.open", args), (results) => ({ plaintext: bytes(results.plaintext) }));
  }
}

/** What a web device's secrets at rest are for (crypto objects spec, rule 252; `talk` from change `web-talk`, rule 390). */
export type WebRestPurpose = "unlock" | "vault" | "locked" | "talk";

/** A web device's key at rest (crypto objects spec, rule 252), held in the instance: it seals what the key page keeps in its own origin's
 * storage and opens it again, and never leaves the instance. Dropping it wipes the key. */
export class RestKey extends Held {
  constructor(link: Link, handle: number) {
    super(link, handle, "rest_key");
    Object.seal(this);
  }

  /** `plaintext` sealed with ChaCha20-Poly1305 under a random nonce, the device's id and the purpose bound as associated data: the nonce, the
   * ciphertext and the tag. `too_large` for a plaintext over 64 KiB. */
  seal(plaintext: Uint8Array): Result<{ readonly sealed: Uint8Array }> {
    return result(callOn(this, "web_rest.seal", { plaintext }), (results) => ({ sealed: bytes(results.sealed) }));
  }

  /** Opens what `seal` sealed under the same PRF output, device and purpose. `malformed` for fewer bytes than a nonce and a tag or more than
   * the largest seal, `open_failed` for one that doesn't open. */
  open(sealed: Uint8Array): Result<{ readonly plaintext: Uint8Array }> {
    return result(callOn(this, "web_rest.open", { sealed }), (results) => ({ plaintext: bytes(results.plaintext) }));
  }
}

function verifiedEnvelope(results: TapeMap): VerifiedEnvelope {
  const call = map(results.call);
  return {
    id: bytes(results.id),
    device: bytes(results.device),
    role: text(results.role),
    nbf: number(results.nbf),
    exp: number(results.exp),
    call: { perDay: number(call.perDay), minutes: number(call.minutes), own: call.own === true, share: call.share === true },
  };
}

function verifiedPreapproval(results: TapeMap): VerifiedPreapproval {
  return {
    id: bytes(results.id),
    device: bytes(results.device),
    role: text(results.role),
    connection: text(results.connection),
    perms: number(results.perms),
    perDay: number(results.perDay),
    first: number(results.first),
    nbf: number(results.nbf),
    exp: number(results.exp),
  };
}

function preapprovalUncovered(value: TapeValue | undefined): PreapprovalUncovered {
  const why = text(value);
  const known = PREAPPROVAL_UNCOVERED.find((each) => each === why);
  if (known === undefined) {
    throw new SyloCryptoError(`the core gave a reason rule 223 doesn't name: ${why}`);
  }
  return known;
}

function routineUncovered(value: TapeValue | undefined): RoutineUncovered {
  const why = text(value);
  const known = ROUTINE_UNCOVERED.find((each) => each === why);
  if (known === undefined) {
    throw new SyloCryptoError(`the core gave a reason rule 218 doesn't name: ${why}`);
  }
  return known;
}

function uncovered(value: TapeValue | undefined): Uncovered {
  const why = text(value);
  if (why !== "line" && why !== "own" && why !== "share" && why !== "minutes" && why !== "per_day") {
    throw new SyloCryptoError(`the core gave a reason rule 169 doesn't name: ${why}`);
  }
  return why;
}

/** A recording part to open on a device (rule 173): the chain whose last head lists the epoch it is sealed to, the scope, the call it is of,
 * and its bytes, a header followed by its segments. */
export interface RecordingPartInput {
  readonly chain: BundleChain;
  readonly scope: string;
  readonly call: string;
  readonly part: Uint8Array;
}

function openPartOn(held: Held, family: "dev" | "device", input: RecordingPartInput): Result<OpenedPart> {
  const args = { chain: chainOf(held, input.chain), scope: input.scope, call: input.call, part: input.part };
  return result(callOn(held, `${family}.open_part`, args), (results) => ({
    part: bytes(results.part),
    audio: bytes(results.audio),
    segments: number(results.segments),
  }));
}

/** What `signHeadOnLine` and `signChangeHeadOnLine` give: the act that holds the head, its statement's members and signer, and what this
 * device's `biometric` key signs when it is that signer. */
export interface LineActBegun {
  readonly act: LineAct;
  readonly members: TapeMap;
  readonly signer: Uint8Array;
  readonly statement: Prepared | null;
}

function lineActBegun(device: PlatformDevice, results: TapeMap): LineActBegun {
  return {
    act: new LineAct(linkOf(device), number(results.act)),
    members: map(results.members),
    signer: bytes(results.signer),
    statement: results.body === null || results.body === undefined ? null : { body: bytes(results.body), message: bytes(results.message) },
  };
}

function keyRole(value: TapeValue | undefined): KeyRole {
  const role = text(value);
  if (role !== "background" && role !== "biometric" && role !== "passcode") {
    throw new SyloCryptoError(`the core gave a key role it doesn't define: ${role}`);
  }
  return role;
}

/** A deposit and what it is checked under: the chain (the newest the Worker fetched, at a redemption), the intent and a renewal's parent, the
 * Worker's cancel records (an empty list for none, never left out) and its clock. */
export interface DepositInput {
  readonly chain: BundleChain;
  readonly intent: Uint8Array;
  readonly parent?: Uint8Array;
  readonly cancelled: readonly CancelRecord[];
  readonly now: number;
  readonly deposit: Uint8Array;
  /** The device whose request proof a deposit came with, which `openDeposit` reads (rule 250): a passkey's intent counts only with its own
   * web device's. `redeem` checks a deposit the Worker already took, and reads none. */
  readonly proved?: Uint8Array;
}

/** The public keys of one generation of the key-release Worker's keys, with their key ids (key release spec, rule 2). */
interface KeyReleaseKeys {
  readonly signPk: Uint8Array;
  readonly signKid: Uint8Array;
  readonly recipientPk: Uint8Array;
  readonly recipientKid: Uint8Array;
  readonly lockPk: Uint8Array;
}

function keyReleaseOf(link: Link, results: TapeMap): KeyRelease {
  const keys = {
    signPk: bytes(results.signPk),
    signKid: bytes(results.signKid),
    recipientPk: bytes(results.recipientPk),
    recipientKid: bytes(results.recipientKid),
    lockPk: bytes(results.lockPk),
  };
  return new KeyRelease(link, number(results.handle), keys);
}

/** The key-release Worker's keys (crypto objects spec, rules 81 to 87): it checks deposits, redeems them and releases their keys with a
 * signed receipt. */
export class KeyRelease extends Held {
  readonly #keys: KeyReleaseKeys;

  constructor(link: Link, handle: number, keys: KeyReleaseKeys) {
    super(link, handle, "keyrelease");
    this.#keys = keys;
    Object.seal(this);
  }

  /** The signing key's public half, which the builds of devices and the Durable Object carry; a copy at each read. */
  get signPk(): Uint8Array {
    return this.#keys.signPk.slice();
  }

  /** The signing key's key id, which a receipt's `by` names; a copy at each read. */
  get signKid(): Uint8Array {
    return this.#keys.signKid.slice();
  }

  /** The recipient key deposits are sealed to, which device builds carry; a copy at each read. */
  get recipientPk(): Uint8Array {
    return this.#keys.recipientPk.slice();
  }

  /** The recipient's key id, which a deposit's header names; a copy at each read. */
  get recipientKid(): Uint8Array {
    return this.#keys.recipientKid.slice();
  }

  /** The lock key devices seal password requests to (key release spec, rule 73), which device builds carry; a copy at each read. */
  get lockPk(): Uint8Array {
    return this.#keys.lockPk.slice();
  }

  /** What a password request says of itself without working out its answer (key release spec, rule 74): the time it was made at and its id `H(request)`, which the
   * object keeps for a few minutes so one request is tried once. `open_failed` for a request sealed for another account, lock, key id or Worker. */
  lockPwPeek(input: {
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly request: Uint8Array;
  }): Result<{ readonly at: number; readonly id: Uint8Array }> {
    return result(callOn(this, "keyrelease.lock_pw_peek", { ...input }), (results) => ({ at: number(results.at), id: bytes(results.id) }));
  }

  /** One try at the Locked folder's password (key release spec, rule 74): the request opened, `t` computed and compared with the verifier kept
   * (`H(t)`). `answer` is `t` sealed to the request's one-time key, only for a right guess; `t` never leaves the module. */
  lockPwAttempt(input: {
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly request: Uint8Array;
    readonly verifier: Uint8Array;
  }): Result<{ readonly matched: boolean; readonly answer?: Uint8Array }> {
    return result(callOn(this, "keyrelease.lock_pw_attempt", { ...input }), (results) => ({
      matched: results.matched === true,
      ...(results.answer === null || results.answer === undefined ? {} : { answer: bytes(results.answer) }),
    }));
  }

  /** The request of a set (key release spec, rule 75) opened: the verifier `H(t)` to keep, and `t` sealed to the request's one-time key. */
  lockPwEnrol(input: {
    readonly account: Uint8Array;
    readonly lock: Uint8Array;
    readonly kid: Uint8Array;
    readonly request: Uint8Array;
  }): Result<{ readonly verifier: Uint8Array; readonly answer: Uint8Array }> {
    return result(callOn(this, "keyrelease.lock_pw_enrol", { ...input }), (results) => ({ verifier: bytes(results.verifier), answer: bytes(results.answer) }));
  }

  /** Checks a deposit as it arrives (rule 83): its intent verified in the background role, the envelope, and every key against the chain's
   * last head. Holds nothing. `scopes` are the deposit's scope epochs. */
  openDeposit(input: DepositInput): Result<VerifiedIntent & { readonly deposit: Uint8Array; readonly scopes: readonly ScopeEpoch[] }> {
    return result(callOn(this, "keyrelease.open_deposit", this.#depositArguments(input)), (results) => ({
      ...verifiedIntent(results),
      deposit: bytes(results.deposit),
      scopes: scopeList(results.scopes),
    }));
  }

  /** Redeems a deposit (rule 83) against the newest chain the Worker fetched: the intent, a renewal's parent and the cancel records checked
   * again. `releasable` are the epochs a release under the same inputs may carry, those the chain's last head still lists; with none left
   * there is no release. Holds nothing: `release` redeems again itself. */
  redeem(input: DepositInput): Result<VerifiedIntent & { readonly deposit: Uint8Array; readonly releasable: readonly ScopeEpoch[] }> {
    return result(callOn(this, "keyrelease.redeem", this.#depositArguments(input)), (results) => ({
      ...verifiedIntent(results),
      deposit: bytes(results.deposit),
      releasable: scopeList(results.releasable),
    }));
  }

  /** Redeems a deposit and releases it to an activation in one step (rules 83 to 85), as each request from your Sylo's object asks: the
   * redemption's checks against `chain` first, then the receipt naming `scopes`, signed, and the release sealed to the activation. Keeps
   * nothing between calls, so no earlier redemption, failed or not, has a say. The receipt's `at` is `now`, when the redemption checked the
   * intent; its account is the chain's, which must be the intent's (`wrong_account`); every epoch in `scopes` must be one this redemption
   * gives (`scope_not_granted`). */
  release(
    input: DepositInput & {
      readonly activationKey: Uint8Array;
      readonly seq: number;
      readonly prev?: Uint8Array;
      readonly scopes: readonly ScopeEpoch[];
      readonly due: number;
    },
  ): Result<{ readonly receipt: Uint8Array; readonly release: Uint8Array }> {
    const args = {
      ...this.#depositArguments(input),
      activationKey: input.activationKey,
      seq: input.seq,
      prev: own(input, "prev") ?? null,
      scopes: scopeEpochs(input.scopes),
      due: input.due,
    };
    return result(callOn(this, "keyrelease.release", args), (results) => ({ receipt: bytes(results.receipt), release: bytes(results.release) }));
  }

  #depositArguments(input: DepositInput): TapeMap {
    return {
      chain: chainOf(this, input.chain),
      intent: input.intent,
      parent: own(input, "parent") ?? null,
      cancelled: cancelRecords(input),
      now: input.now,
      deposit: input.deposit,
      proved: own(input, "proved") ?? null,
    };
  }
}
