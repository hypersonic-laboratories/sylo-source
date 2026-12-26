// This account's own person record, as its devices keep it up (crypto objects spec, change `peers`, rules 346 to 348 and 356 to 358; backend
// API spec, rules 22, 203, 204 and 209): the line, a short chain of statements that tells another account which identity key is current and
// who may hand it on, and the card, one `peers` epoch's two public keys. A phone publishes the first statement and the card, and makes every
// head that changes the trusted set, and every rotation, together with the statement that states it.
//
// What is here: the three routes; the one fact a device remembers of its line, its statement 0; the check a served line passes before a
// device signs on it or relies on it; the rule for when the first statement may be published; and the look at start that publishes what
// is missing. Every signature, and every check of a statement or a card, is the crypto core's (core/device/app-device.ts): this module
// moves bytes and decides when to ask.
//
// Publishing is behind `RELEASE.peers` (release.ts): a build with it off reads no line, publishes nothing, and makes every head as it did
// before. The checks themselves have no switch: whoever reads a served line here gets it checked.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import { PEERS_CORE } from "./peers-core.ts";

/**
 * The failure a place that signs no line statement gives for an act that would move the line (the desktop app, a browser): the person
 * does it from their phone, as they do "Remove and lock out".
 */
export const USE_PHONE = "use_phone";

/**
 * The account's served line as an act is given it: every statement from number 0, already checked (`takeLine`), and whether this place
 * signs line statements (`here`: a phone). An empty list is an account with no line, whose heads are made as they always were.
 */
export interface OnLine {
  readonly statements: readonly Uint8Array[];
  readonly here: boolean;
  /**
   * Why the served line wasn't taken, when it wasn't (`statements` is then empty): the act makes its head as it always did, and is
   * refused with this code only if that head is one the line would have to state. So a line that can't be read or isn't the one this
   * device remembers never stops an act that leaves the trusted set alone, such as removing a browser.
   */
  readonly untaken?: string;
}

/** Whether `line` is one an act signs on: read, and holding a statement. */
export function isOnLine(line: OnLine | undefined): line is OnLine {
  return line !== undefined && line.statements.length > 0;
}

/** Who signs a first statement on this device: its trusted `biometric` key, the identity key on a chain with no trusted signer, or nobody here. */
export type LineSigner = "biometric" | "identity" | "none";

/**
 * A line statement 0 as a device knows it: its bytes, its id, when it was signed, and whether its signer is one the device's verified
 * chain trusts now (in the trusted set after its last head, or the identity key on a chain whose set is empty).
 */
export interface FirstStatement {
  readonly bytes: Uint8Array;
  readonly id: Uint8Array;
  readonly at: number;
  readonly current: boolean;
}

/** A served line checked against the device's own chain: the tip's number, statement 0 and the device's clock; or the core's code. */
export type LineChecked =
  | { readonly ok: true; readonly n: number; readonly first: FirstStatement; readonly now: number }
  | { readonly ok: false; readonly code: string };

/** How far past the device's clock a statement 0 may say it was signed (crypto objects spec, rule 358): two minutes. */
export const FIRST_SKEW_MS = 120_000;
/** A served statement 0 that isn't the one remembered, and isn't a start-over this device takes: the remembered one stays. */
export const LINE_SWAPPED = "line_swapped";
/** A served line the core refused for a reason that isn't the line's own word (a signer, a signature): said as one code. */
export const LINE_REFUSED = "line_refused";
/** The codes of a served line this device didn't take: each is said to the person in one plain sentence (./line-words.ts). */
export const LINE_TROUBLE: ReadonlySet<string> = new Set([LINE_SWAPPED, LINE_REFUSED, "stale_line", "not_yet_valid", "line_mismatch", "line_broken"]);
/** The core's own words for a line: kept as they are. Any other refusal of a line is `line_refused`. */
const CORE_LINE: ReadonlySet<string> = new Set(["stale_line", "line_mismatch", "line_broken", "not_yet_valid"]);

/** Where the backend is, with the person's backend token. */
export interface RecordTarget {
  readonly origin: string;
  readonly backendToken: () => Promise<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** How a request is proven: by this device, for exactly the bytes sent. */
export type Prove = (request: { readonly method: string; readonly target: string; readonly body: Uint8Array }) => Uint8Array;

/** What a route came to when it didn't answer what was asked: the backend's code and the core's (`detail`), or `network`. */
export interface RecordRefused {
  readonly ok: false;
  readonly code: string;
  readonly detail?: string;
  /** How long the backend asks to wait before the next try, in seconds, where its answer says (`Retry-After`). */
  readonly retryAfter?: number;
}

interface Answered {
  readonly status: number;
  readonly json: unknown;
  readonly retryAfter?: number;
}

/** The longest wait a `Retry-After` is taken for: a day. */
const MAX_RETRY_AFTER = 86_400;

const REQUEST_TIMEOUT_MS = 15_000;
const CODE = /^[a-z_]{1,40}$/;
/** A line is read in pages of at most 256 statements, and no line is longer than its chain's 1000 heads: more pages than that is no line. */
const MAX_PAGES = 8;

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function codeOf(json: unknown, member: string): string | undefined {
  const value = typeof json === "object" && json !== null ? Reflect.get(json, member) : undefined;
  return typeof value === "string" && CODE.test(value) ? value : undefined;
}

async function call(target: RecordTarget, method: "GET" | "PUT", path: string, body?: string, prove?: Prove): Promise<Answered | undefined> {
  try {
    const headers: Record<string, string> = { authorization: `Bearer ${await target.backendToken()}` };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (prove !== undefined) {
      headers["sylo-proof"] = encodeBase64url(prove({ method, target: path, body: new TextEncoder().encode(body ?? "") }));
    }
    const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
    const response = await send(`${target.origin}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const seconds = Number(response.headers.get("retry-after"));
    const retryAfter = Number.isInteger(seconds) && seconds > 0 ? Math.min(seconds, MAX_RETRY_AFTER) : undefined;
    return { status: response.status, json: await response.json().catch(() => undefined), ...(retryAfter === undefined ? {} : { retryAfter }) };
  } catch {
    return undefined;
  }
}

function refusedOf(answer: Answered | undefined): RecordRefused {
  if (answer === undefined || answer.status >= 500) {
    return { ok: false, code: "network", ...(answer?.retryAfter === undefined ? {} : { retryAfter: answer.retryAfter }) };
  }
  const detail = codeOf(answer.json, "detail");
  return {
    ok: false,
    code: codeOf(answer.json, "error") ?? "unexpected",
    ...(detail === undefined ? {} : { detail }),
    ...(answer.retryAfter === undefined ? {} : { retryAfter: answer.retryAfter }),
  };
}

/**
 * An account's record as the backend serves it: its whole line from statement 0 (empty for an account with none), its newest card, and its newest
 * talk card under the identity it has now (backend API spec, rule 237).
 */
export interface OwnRecord {
  readonly line: readonly Uint8Array[];
  readonly card: Uint8Array | undefined;
  readonly talk: Uint8Array | undefined;
}

/**
 * Reads this account's own record (`get_person` of itself, rule 204): the line page by page from number 0, and both cards. Nothing of it
 * is trusted until checked (`takeLine`; for the talk card, ./talk-keys.ts).
 */
export async function readOwnRecord(target: RecordTarget, account: Uint8Array): Promise<({ readonly ok: true } & OwnRecord) | RecordRefused> {
  const line: Uint8Array[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const read = await readPage(target, account, line.length);
    if (!read.ok) {
      return read;
    }
    line.push(...read.statements);
    if (!read.more) {
      return { ok: true, line, card: read.card, talk: read.talk };
    }
    if (read.statements.length === 0) {
      // more to come and nothing given: an answer that would never end
      return UNEXPECTED;
    }
  }
  return UNEXPECTED;
}

const UNEXPECTED: RecordRefused = Object.freeze({ ok: false, code: "unexpected" });

interface Page extends Omit<OwnRecord, "line"> {
  readonly ok: true;
  readonly statements: Uint8Array[];
  readonly more: boolean;
}

/** One page of the account's own record: the statements from number `from` on, whether more follow, and the cards. */
async function readPage(target: RecordTarget, account: Uint8Array, from: number): Promise<Page | RecordRefused> {
  const answer = await call(target, "GET", `/v1/people/${encodeBase64url(account)}?n=${from}`);
  if (answer?.status !== 200) {
    return refusedOf(answer);
  }
  const parsed = responseSchemas.get_person.safeParse(answer.json);
  if (!parsed.success) {
    return UNEXPECTED;
  }
  const statements: Uint8Array[] = [];
  for (const text of parsed.data.line ?? []) {
    const statement = decodeBase64url(text);
    if (statement === undefined) {
      return UNEXPECTED;
    }
    statements.push(statement);
  }
  const card = parsed.data.card === undefined ? undefined : decodeBase64url(parsed.data.card);
  const talk = parsed.data.talk === undefined ? undefined : decodeBase64url(parsed.data.talk);
  if ((parsed.data.card !== undefined && card === undefined) || (parsed.data.talk !== undefined && talk === undefined)) {
    return UNEXPECTED;
  }
  return { ok: true, statements, more: parsed.data.more === true, card, talk };
}

/** Publishes a first statement (`put_line`, rule 209), proven by this device. The same statement again is a safe retry. */
export async function putLine(target: RecordTarget, statement: Uint8Array, prove: Prove): Promise<{ readonly ok: true } | RecordRefused> {
  const answer = await call(target, "PUT", "/v1/people/line", JSON.stringify({ statement: encodeBase64url(statement) }), prove);
  return answer?.status === 200 && responseSchemas.put_line.safeParse(answer.json).success ? { ok: true } : refusedOf(answer);
}

/** Publishes a card (`put_card`, rule 203), proven by this device. The same card again, or another device's for the same epoch, changes nothing. */
export async function putCard(target: RecordTarget, card: Uint8Array, prove: Prove): Promise<{ readonly ok: true; readonly epoch: number } | RecordRefused> {
  const answer = await call(target, "PUT", "/v1/people/card", JSON.stringify({ card: encodeBase64url(card) }), prove);
  const parsed = answer?.status === 200 ? responseSchemas.put_card.safeParse(answer.json) : undefined;
  return parsed?.success === true ? { ok: true, epoch: parsed.data.epoch } : refusedOf(answer);
}

/**
 * Publishes a talk card (`put_talk_card`, rule 236), proven by this device. The same card again changes nothing, so it is a safe retry; of two
 * devices' cards of one number the backend takes one, and answers the other `card_taken`.
 */
export async function putTalkCard(target: RecordTarget, card: Uint8Array, prove: Prove): Promise<{ readonly ok: true } | RecordRefused> {
  const answer = await call(target, "PUT", "/v1/people/talk-card", JSON.stringify({ card: encodeBase64url(card) }), prove);
  return answer?.status === 200 && responseSchemas.put_talk_card.safeParse(answer.json).success ? { ok: true } : refusedOf(answer);
}

// What a device remembers of its account's line: statement 0, by its id and the time it was signed. Kept by account, in the clear: it is
// what the backend serves, and nothing here is a key.

function keptKey(account: Uint8Array): string {
  return `sylo.line.${encodeBase64url(account)}`;
}

/**
 * The statement 0 this device remembers for `account`; undefined when it remembers none. A note that is there and doesn't parse is no
 * note: the next line the core verifies is a first sight, and the note is written again, so a note that went bad never shuts a device
 * out for good. A store that can't be read is another matter, and throws: the note may be there (a keychain that is locked, say),
 * and taking a line as a first sight on that would let the start-up look sign over a line the device knows.
 */
export async function readFirstKept(store: DeviceStore, account: Uint8Array): Promise<{ readonly id: Uint8Array; readonly at: number } | undefined> {
  const text = await store.get(keptKey(account));
  let value: unknown;
  try {
    value = JSON.parse(text ?? "null");
  } catch {
    return undefined;
  }
  const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
  const named = member("id");
  const id = typeof named === "string" ? decodeBase64url(named) : undefined;
  const at = member("at");
  return id === undefined || typeof at !== "number" ? undefined : { id, at };
}

async function keepFirst(store: DeviceStore, account: Uint8Array, first: FirstStatement): Promise<void> {
  await store.set(keptKey(account), JSON.stringify({ id: encodeBase64url(first.id), at: first.at }));
}

/** What a flow needs of the device to take a line: its account, and the core's check of a line against its own chain. */
export interface LineReader {
  account(): Uint8Array;
  checkLine(statements: readonly Uint8Array[]): LineChecked;
}

/**
 * A served line taken: the line as an act signs on it and the card served with it. At a lock-out, also `mismatch`, the code the line
 * would have been refused with for any other act, and `remember`, which writes the served statement 0 as the one this device
 * remembers: nothing is written when the line is taken, and the lock-out calls it only once its handoff is signed and its new key
 * kept. Or why not, with `plain`: what an act other than a lock-out is given in its place.
 */
export type TakenLine =
  | {
      readonly ok: true;
      readonly line: OnLine;
      readonly card: Uint8Array | undefined;
      /** The talk card served with the line, unchecked: what tells a lock-out that the account has one (crypto objects spec, rule 383). */
      readonly talk?: Uint8Array;
      readonly mismatch?: string;
      readonly remember?: () => Promise<void>;
    }
  | { readonly ok: false; readonly code: string; readonly retryAfter?: number; readonly plain: OnLine };

/**
 * Whether a served line that passed the core's check may be taken, given the statement 0 this device remembers (crypto objects spec,
 * rule 358, "What a device remembers"); undefined when it may, the refusal's code when not:
 * - the statement 0 it remembers: taken, whatever its time says;
 * - any other statement 0 that says it was signed more than two minutes past the device's clock: `not_yet_valid`. Remembered, it
 *   would keep every honest later one out;
 * - none remembered: taken. First sight takes whatever line the core verifies;
 * - another statement 0: taken only as a line started over, when its signer is one the device's verified chain trusts now, and it was
 *   signed after the one remembered. Anything else is `line_swapped`, and the remembered one stays.
 *
 * The core's check holds every `set` and `rotate` statement to its head's own signer, so a signer the person has since replaced
 * can't sign a whole line, but for the cases rule 358 states: replaced signers that themselves signed the heads after a statement 0,
 * and a line the account has since started over. Both pass the core's check, and this memory is what refuses them on a device that
 * has seen its line before.
 */
export function refusalOf(kept: { readonly id: Uint8Array; readonly at: number } | undefined, served: FirstStatement, now: number): string | undefined {
  if (kept !== undefined && same(kept.id, served.id)) {
    return undefined;
  }
  if (served.at > now + FIRST_SKEW_MS) {
    return "not_yet_valid";
  }
  if (kept === undefined) {
    return undefined;
  }
  return served.current && served.at > kept.at ? undefined : LINE_SWAPPED;
}

/**
 * Takes this account's served line before an act signs on it (rule 357's "checked before it is signed on"): read whole, checked against
 * the device's own chain by the core, and held to the statement 0 the device remembers. Not taken, the code is:
 * - `network`, or the backend's code, when it wasn't read;
 * - the core's word for a line that doesn't pass (`line_mismatch`, `line_broken`), or `line_refused` for any other refusal of it (a
 *   signer that isn't its head's, a signature);
 * - `stale_line` when the device remembers a line and is served none;
 * - `line_swapped` when it is served another statement 0 that isn't a start-over it takes (`refusalOf`), and `not_yet_valid` for
 *   another statement 0 timed past its clock.
 *
 * What the memory guards is approvals, removals and putting words on record. A lock-out (`lockOut`) is not held to it, because ending
 * a thief's access comes first: whatever line the core verifies is taken, with the code it would have had as `mismatch`; and where
 * none is served, the rotation is made as on an account with no line. Only two things stop a lock-out here: the line couldn't be
 * read, or the core itself refuses it. What that costs: the people linked with another line of this account link again. Taking a line
 * for a lock-out writes nothing: what this device remembers changes only once the lock-out has signed (`remember`), so starting one
 * and dismissing its check resets nothing.
 * - `unavailable` when the device's store couldn't say what it remembers: nothing but a lock-out goes on then.
 */
export async function takeLine(input: TakeInput): Promise<TakenLine> {
  const untaken = (code: string, retryAfter?: number): TakenLine => ({
    ok: false,
    code,
    ...(retryAfter === undefined ? {} : { retryAfter }),
    plain: { statements: [], here: input.here, untaken: code },
  });
  let account: Uint8Array;
  try {
    account = input.device.account();
  } catch {
    return untaken("unavailable");
  }
  const read = await readOwnRecord(input.target, account);
  if (!read.ok) {
    return untaken(read.code, read.retryAfter);
  }
  const remembered = await rememberedFor(input, account);
  if (remembered === "unavailable") {
    // what it remembers can't be read just now: not a first sight, and nothing is signed on a guess
    return untaken("unavailable");
  }
  const { kept } = remembered;
  if (read.line.length === 0) {
    return noLine(input, kept, read) ?? untaken("stale_line");
  }
  const checked = input.device.checkLine(read.line);
  if (!checked.ok) {
    return untaken(CORE_LINE.has(checked.code) ? checked.code : LINE_REFUSED);
  }
  const refusal = refusalOf(kept, checked.first, checked.now);
  if (refusal !== undefined && input.lockOut !== true) {
    return untaken(refusal);
  }
  const cards = cardsOf(read, input.talk);
  const isNew = kept === undefined || !same(kept.id, checked.first.id);
  const remember = isNew ? (): Promise<void> => keepFirst(input.store, account, checked.first) : undefined;
  if (input.lockOut !== true) {
    // not a reason to stop the act: a store that won't take it leaves the next look to remember it
    await remember?.().catch(() => undefined);
    return { ok: true, line: { statements: read.line, here: input.here }, ...cards };
  }
  // a lock-out remembers the served statement 0 itself, once it has signed on it
  return {
    ok: true,
    line: { statements: read.line, here: input.here },
    ...cards,
    ...(refusal === undefined ? {} : { mismatch: refusal }),
    ...(remember === undefined ? {} : { remember }),
  };
}

/** The cards a record came with: the talk card only for a build that keeps talk keys up. */
function cardsOf({ card, talk }: OwnRecord, talks = false): { readonly card: Uint8Array | undefined; readonly talk?: Uint8Array } {
  return { card, ...(talks && talk !== undefined ? { talk } : {}) };
}

interface TakeInput {
  readonly device: LineReader;
  readonly store: DeviceStore;
  readonly target: RecordTarget;
  readonly here: boolean;
  readonly lockOut?: boolean;
  /** Whether this build keeps the account's talk keys up here: the served talk card is then handed on, which has a lock-out make the next keys. */
  readonly talk?: boolean;
}

/** What this device remembers of the account's statement 0, or `unavailable` when its store can't say; a lock-out goes on as with none. */
async function rememberedFor(input: TakeInput, account: Uint8Array): Promise<{ readonly kept: Awaited<ReturnType<typeof readFirstKept>> } | "unavailable"> {
  try {
    return { kept: await readFirstKept(input.store, account) };
  } catch {
    return input.lockOut === true ? { kept: undefined } : "unavailable";
  }
}

/**
 * No line served. An account with none makes its heads as it always did. One this device remembers a line of is being shown none:
 * nothing else is signed as if it had none (undefined); a lock-out is, and a backend that holds the line answers `line_missing`.
 */
function noLine(input: TakeInput, kept: { readonly id: Uint8Array } | undefined, read: OwnRecord): TakenLine | undefined {
  const line: OnLine = { statements: [], here: input.here };
  if (kept === undefined) {
    return { ok: true, line, ...cardsOf(read, input.talk) };
  }
  return input.lockOut === true ? { ok: true, line, ...cardsOf(read, input.talk), mismatch: "stale_line" } : undefined;
}

/** A line that wasn't taken, with `code`: what `takeLine` answers, for the flows' tests to stand in with. */
export function untakenLine(code: string, here = true): TakenLine {
  return { ok: false, code, plain: { statements: [], here, untaken: code } };
}

/**
 * How a flow takes the line just before it signs: left out where the build reads none (`RELEASE.peers` off), and every head is made as
 * before. A lock-out says it is one.
 */
export type LineSource = (lockOut?: boolean) => Promise<TakenLine>;

/** The line `source` takes; undefined where the build reads none. */
export async function lineFrom(source: LineSource | undefined, lockOut?: boolean): Promise<TakenLine | undefined> {
  return source === undefined ? undefined : source(lockOut);
}

/** The line an act other than a lock-out is given: the one taken, or its stand-in when it wasn't (`OnLine.untaken`); undefined where none is read. */
export function lineForAct(taken: TakenLine | undefined): OnLine | undefined {
  if (taken === undefined) {
    return undefined;
  }
  return taken.ok ? taken.line : taken.plain;
}

/** A device's registration, as far as the first statement's rule reads it. */
export interface CoreRegistration {
  readonly device: Uint8Array;
  readonly core?: number;
}

/**
 * Whether the account's first statement may be published (rule 357): every full device the last head lists has registered a core version
 * that knows `peers` (3 or later). A full device with no registration, or one that says no version, is one that doesn't: until it
 * updates, the account has no line and no card, and no device of it is kept from anything by another's update.
 */
export function everyCoreKnowsPeers(full: readonly Uint8Array[], registered: readonly CoreRegistration[]): boolean {
  return full.every((id) => registered.some((each) => same(each.device, id) && (each.core ?? 0) >= PEERS_CORE));
}

/** What publishing needs of this device (core/device/app-device.ts implements it; the tests stand in). */
export interface RecordDevice extends LineReader {
  /** Whether the last head lists an epoch of `scope`, current or not: what says the account already has the scope. */
  listsEpoch(scope: string): boolean;
  /** The head adding an epoch of `scope`, and how to keep it once stored. */
  headAddingEpoch(scope: string): { readonly head: Uint8Array; keep(): Promise<void> } | undefined;
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
  fullDevices(): readonly Uint8Array[];
  lineSigner(): LineSigner;
  firstStatement(
    input: { readonly replaces?: Uint8Array },
    prompt: string,
  ): Promise<{ readonly ok: true; readonly statement: Uint8Array } | { readonly ok: false; readonly code: string }>;
  peerCard(): { readonly ok: true; readonly card: Uint8Array; readonly epoch: number } | { readonly ok: false; readonly code: string };
  /** A served card's epoch, checked against this device's chain; undefined for one the chain doesn't bear out. */
  cardEpoch(card: Uint8Array): number | undefined;
  /** A line statement's id and time, read by the core; undefined for bytes that are none. */
  readStatement(statement: Uint8Array): { readonly id: Uint8Array; readonly at: number } | undefined;
  /** Whether this device keeps a rotation it hasn't seen through, readable or not (crypto objects spec, rule 340, step 7). */
  rotationPending(): Promise<boolean>;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array;
}

/** The routes publishing uses beyond the record's own: the chain, a head stored, and the registrations. */
export interface PublishRoutes {
  chain(): Promise<readonly Uint8Array[] | undefined>;
  postHead(head: Uint8Array): Promise<"stored" | "conflict" | "failed">;
  registrations(): Promise<readonly CoreRegistration[] | undefined>;
}

/**
 * What a look came to: `published`, the account has its line and its card; `waiting`, something isn't ready and a later look tries
 * again, with why (`cores`: a full device has yet to update; `not_writable`: the `peers` epoch is too new to seal to; `no_signer`: another
 * device of the account holds the trusted key; `rotation`: this device keeps a rotation it hasn't seen through; `background`: the app
 * isn't in front, and nobody is asked for a check then; a code of the backend's or the core's otherwise) and, in `again`, how long to
 * wait where it isn't the usual few minutes; `broken`, the served line doesn't pass and only starting it over mends it, which is never
 * done without the person.
 */
export type Published =
  | { readonly state: "published" }
  | { readonly state: "waiting"; readonly why: string; readonly again?: number }
  | { readonly state: "broken"; readonly why: string };

const PEERS = "peers";
/** The codes of a line that can't state its chain any more, or that this device was shown in place of its own: starting over is the only way on. */
const BROKEN: ReadonlySet<string> = new Set(["line_mismatch", "line_broken", "stale_line", LINE_REFUSED, LINE_SWAPPED, "not_yet_valid"]);
/** How long a look waits after the backend refused what it sent: an hour. Asking again sooner changes nothing. */
export const REFUSED_WAIT_MS = 3_600_000;
/** How long after the person dismissed the check the first statement needs: a day. It is never asked again and again. */
export const CANCELLED_WAIT_MS = 86_400_000;
/** The backend's refusals of a first statement that no later try of the same bytes mends: the statement is made again, after the wait. */
const STATEMENT_DEAD: ReadonlySet<string> = new Set([
  "line_mismatch",
  "stale_line",
  "line_broken",
  "unknown_key",
  "bad_signature",
  "wrong_account",
  "invalid_object",
]);

export interface PublishInput {
  readonly device: RecordDevice;
  readonly store: DeviceStore;
  readonly target: RecordTarget;
  readonly routes: PublishRoutes;
  /** What the `biometric` key's check shows when it signs the first statement. */
  readonly prompt: string;
  /** Whether the person may be asked for a check now: the app is in front. Left out, they may. */
  readonly mayAsk?: () => boolean;
  /**
   * Run once the first statement is signed and before it goes out, with the talk card served, where this build keeps talk keys up: an account that has
   * one needs its next one beside a new line (crypto objects spec, rule 357). A code keeps the statement from going out.
   */
  readonly beforeFirst?: (talk: Uint8Array | undefined) => Promise<true | { readonly why: string; readonly again?: number }>;
}

function proverOf(device: RecordDevice): Prove {
  return (request) => device.requestProof({ ...request, account: device.account() });
}

/**
 * How long to wait after a route's refusal: what the backend asked, as it asked it (the look's own five minutes are the floor); an
 * hour for a refusal that said nothing; the usual wait when it wasn't reached.
 */
function waitAfter(refused: { readonly code: string; readonly retryAfter?: number }): { readonly again?: number } {
  if (refused.retryAfter !== undefined) {
    return { again: refused.retryAfter * 1000 };
  }
  // not reached, or this device's own store couldn't say what it remembers just now: neither is a refusal, and both mend soon
  return refused.code === "network" || refused.code === "unavailable" ? {} : { again: REFUSED_WAIT_MS };
}

// A first statement this device signed and the backend doesn't hold yet, by account: kept in memory for this run of the app, so the
// same bytes go again and the person is asked once. It is public, what the backend will serve.
const signedFirst = new Map<string, Uint8Array>();

/** Tests only: no first statement is held. */
export function forgetSignedFirstForTests(): void {
  signedFirst.clear();
}

/**
 * Whether every full device's core knows `peers` (rule 357), by what each registered: `network` when the backend didn't say. Asked before
 * the first `peers` epoch is added as well as before the first statement: the card made with that epoch needs the line (the edge-to-backend
 * API spec, rule 203). An older core refuses no head for the scope's name (rule 64).
 */
async function coresKnow(input: PublishInput): Promise<true | "network" | "cores"> {
  const registered = await input.routes.registrations();
  if (registered === undefined) {
    return "network";
  }
  return everyCoreKnowsPeers(input.device.fullDevices(), registered) ? true : "cores";
}

/**
 * Adds the account's first `peers` epoch in a head of its own, a plain head like any epoch added (rule 344); true once the last head
 * lists one, current or not, as the other scopes an account lacks are judged.
 */
async function ensureEpoch(input: PublishInput): Promise<true | string> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (input.device.listsEpoch(PEERS)) {
      return true;
    }
    const known = await coresKnow(input);
    if (known !== true) {
      return known;
    }
    const next = input.device.headAddingEpoch(PEERS);
    if (next === undefined) {
      return "epoch";
    }
    const posted = await input.routes.postHead(next.head);
    if (posted === "stored") {
      await next.keep();
      return true;
    }
    const chain = posted === "conflict" ? await input.routes.chain() : undefined;
    if (chain === undefined || !(await input.device.adoptChain(chain))) {
      return "epoch";
    }
  }
  return input.device.listsEpoch(PEERS) ? true : "epoch";
}

/** How long a check that signed nothing waits: a day when the person dismissed it, an hour when it failed or the key stopped opening. */
function promptWait(code: string): { readonly again?: number } {
  if (code === "cancelled") {
    return { again: CANCELLED_WAIT_MS };
  }
  return code === "failed" || code === "invalidated" ? { again: REFUSED_WAIT_MS } : {};
}

/** The account's first statement, signed: the one this run already holds, or a new one, after the check its signer needs. */
async function signedStatement(
  input: PublishInput,
  account: string,
  replaces: Uint8Array | undefined,
): Promise<{ readonly statement: Uint8Array } | Published> {
  const held = signedFirst.get(account);
  if (held !== undefined) {
    return { statement: held };
  }
  const signer = input.device.lineSigner();
  if (signer === "none") {
    return { state: "waiting", why: "no_signer" };
  }
  if (signer === "biometric" && input.mayAsk?.() === false) {
    // nobody is shown a check for an app they aren't looking at
    return { state: "waiting", why: "background" };
  }
  const signed = await input.device.firstStatement(replaces === undefined ? {} : { replaces }, input.prompt);
  if (!signed.ok) {
    return { state: "waiting", why: signed.code, ...promptWait(signed.code) };
  }
  signedFirst.set(account, signed.statement);
  return { statement: signed.statement };
}

/** What the backend serves of an account whose first statement goes out: its talk card, and the statement 0 the new one replaces. */
interface FirstOver {
  readonly replaces?: Uint8Array | undefined;
  readonly talk?: Uint8Array | undefined;
}

/**
 * Publishes this account's first statement (rule 357), once every full device's core knows `peers`: signed by this device's trusted
 * `biometric` key after its check, or by the identity key on a chain with no trusted signer. The signed statement is held for this run
 * of the app, so a try that didn't land sends the same bytes again and asks nobody twice. Once the backend holds it, it is the statement
 * 0 this device remembers: it made it. `served` is the record as it stands: a statement 0 in it is the one a line that starts over replaces.
 */
export async function publishFirst(input: PublishInput, served: FirstOver = {}): Promise<Published | "stored"> {
  const known = await coresKnow(input);
  if (known !== true) {
    return { state: "waiting", why: known };
  }
  const account = encodeBase64url(input.device.account());
  const signed = await signedStatement(input, account, served.replaces);
  if (!("statement" in signed)) {
    return signed;
  }
  const isReady = (await input.beforeFirst?.(served.talk)) ?? true;
  if (isReady !== true) {
    return { state: "waiting", ...isReady };
  }
  // Asked again right before the post: a first statement stored in front of a rotation this device made meanwhile would leave that
  // rotation's head, made for an account with no line, answered `line_missing` for good.
  if (await input.device.rotationPending().catch(() => true)) {
    return { state: "waiting", why: "rotation" };
  }
  const put = await putLine(input.target, signed.statement, proverOf(input.device));
  if (!put.ok) {
    const why = put.detail ?? put.code;
    if (STATEMENT_DEAD.has(why)) {
      // these bytes can never land: after the wait a new statement is signed, on the chain as it stands then
      signedFirst.delete(account);
    }
    return { state: "waiting", why, ...waitAfter(put) };
  }
  signedFirst.delete(account);
  const made = input.device.readStatement(signed.statement);
  if (made !== undefined) {
    await keepFirst(input.store, input.device.account(), { bytes: signed.statement, ...made, current: true }).catch(() => undefined);
  }
  return "stored";
}

/** Publishes this account's card when the backend serves none, or one of an older epoch (rule 348). */
async function publishCard(input: PublishInput, served: Uint8Array | undefined): Promise<Published> {
  const made = input.device.peerCard();
  if (!made.ok) {
    return { state: "waiting", why: made.code };
  }
  const held = served === undefined ? undefined : input.device.cardEpoch(served);
  if (held !== undefined && held >= made.epoch) {
    return { state: "published" };
  }
  const put = await putCard(input.target, made.card, proverOf(input.device));
  if (put.ok) {
    return { state: "published" };
  }
  const why = put.detail ?? put.code;
  // `no_line` and `not_writable` mend themselves soon: the next look sends it again, and nothing else waits on it
  return { state: "waiting", why, ...(why === "no_line" || why === "not_writable" ? {} : waitAfter(put)) };
}

/** A line that wasn't taken, as a look says it: broken when only starting over mends it, waiting otherwise. */
function notTaken(taken: Extract<TakenLine, { ok: false }>): Published {
  return BROKEN.has(taken.code) ? { state: "broken", why: taken.code } : { state: "waiting", why: taken.code, ...waitAfter(taken) };
}

/**
 * The look (rules 348 and 357), at start and whenever the device's chain lists a new `peers` epoch: the chain read; a `peers` epoch
 * added to an account that lists none; the served line read and checked against this device's own chain, tip and all; the first
 * statement published where the account has no line and every full device's core knows `peers`; then the card, where the backend
 * serves none of the current epoch. Each step that doesn't go leaves the rest for a later look. Nothing is looked at while this device
 * keeps a rotation it hasn't seen through: a head added in front of the rotation's would take its place. A line that doesn't pass is
 * reported and left: starting it over is the person's to ask for (./line-over.ts).
 */
export async function publishRecord(input: PublishInput): Promise<Published> {
  if (await input.device.rotationPending().catch(() => true)) {
    return { state: "waiting", why: "rotation" };
  }
  const chain = await input.routes.chain();
  if (chain === undefined) {
    return { state: "waiting", why: "network" };
  }
  if (!(await input.device.adoptChain(chain))) {
    // the backend's chain isn't this device's (it is behind, or doesn't keep this device's pin): its line is judged on neither
    return { state: "waiting", why: "chain" };
  }
  const listed = await ensureEpoch(input);
  if (listed !== true) {
    return { state: "waiting", why: listed };
  }
  let taken = await takeLine({ device: input.device, store: input.store, target: input.target, here: true, talk: input.beforeFirst !== undefined });
  if (!taken.ok) {
    return notTaken(taken);
  }
  if (taken.line.statements.length === 0) {
    const first = await publishFirst(input, { talk: taken.talk });
    if (first !== "stored") {
      return first;
    }
    // read back and checked as any served line is
    taken = await takeLine({ device: input.device, store: input.store, target: input.target, here: true });
    if (!taken.ok) {
      return notTaken(taken);
    }
    if (taken.line.statements.length === 0) {
      return { state: "waiting", why: "stale_line" };
    }
  }
  return publishCard(input, taken.card);
}
