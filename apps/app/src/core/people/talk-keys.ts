// This account's own talk keys, as a phone keeps them up (crypto objects spec, change `talk`, rules 371 to 374 and 383; the chats spec, rule 20):
// the first epoch of `talk-box`, a vault record that keeps two secrets, and the public card that lets other people seal a chat to them. Nobody
// is asked for anything here, and nobody's chats are read: a phone does this by itself at its start and after a lock-out.
//
// The order is what makes a stop harmless. The record is stored before its card is sent, so a card that is out always has its record; and the
// card the backend took decides, so of two phones that make one at once, the second lets go of its own record and uses the other's. A look
// starts from what the backend holds each time and keeps no step of its own, so one that stopped anywhere is taken up by the next.
//
// Every secret stays in the crypto core (core/device/app-device.ts, `talkDevice`): what is held and handed on here is public, or sealed.
import type { AddedHead } from "../device/app-device.ts";
import type { Applied } from "../devices/backend.ts";
import { type BackendTarget, BackendUnreachable } from "../recovery/backend.ts";
import type { VaultRecords } from "../vault/records.ts";
import { type Prove, putTalkCard, REFUSED_WAIT_MS, type RecordTarget, readOwnRecord } from "./own-line.ts";

/** The name of the epochs a talk record's inner box is sealed under (rule 371). */
export const TALK_BOX = "talk-box";
/** The kind of a talk record in the vault (rule 373). */
export const TALK_KIND = "talk";
/** How far ahead the first epoch of `talk-box` may start and be waited for (rule 371): one further is no honest device's. */
export const FAR_AHEAD_MS = 86_520_000;

/** A card's number (rule 372): the account's count of rotations, then the card's own number, from 1 after each. */
export interface TalkNumber {
  readonly rotations: number;
  readonly n: number;
}

/** One number of talk keys, by its three public keys. */
export interface TalkPublic extends TalkNumber {
  readonly pk: Uint8Array;
  readonly spk: Uint8Array;
  readonly apk: Uint8Array;
}

/** Talk keys the core made and holds no more: their record at version 1, their card, and their public halves. */
export interface TalkMadeHere {
  readonly id: string;
  readonly envelope: Uint8Array;
  readonly card: Uint8Array;
  readonly keys: TalkPublic;
}

type Answer<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** Whether the chain has an epoch a device may seal to: `ahead` says in how many ms the first one listed starts. */
export type EpochStand = "current" | "none" | "unknown_kem" | { readonly ahead: number };

/** This device's part (core/device/app-device.ts `talkDevice`): a phone's native core of version 5 or above, and no other. */
export interface TalkDevice {
  account(): Uint8Array;
  /** Whether this device's own root key gives the identity its chain ends at: not once another device's lock-out removed this one. */
  ownsIdentity(): boolean;
  /** Whether this device keeps a rotation it hasn't seen through (rule 340, step 7). */
  rotationPending(): Promise<boolean>;
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
  /** The vault as the chain has it (rules 119 and 120): `none` before it is added, `update` for one this build doesn't know. */
  vault(): "ready" | "none" | "update" | "broken";
  epoch(scope: string): EpochStand;
  headAddingVault(): AddedHead | undefined;
  headAddingEpoch(scope: string): AddedHead | undefined;
  dropLapsedAt(target: BackendTarget): Promise<boolean>;
  /** A talk card checked against this device's own chain (`verify_own_talk_card`, rule 376). */
  checkCard(card: Uint8Array): Answer<TalkPublic>;
  /** New talk keys under the number `n` (`make_talk`, rule 374). */
  make(n: number): Answer<TalkMadeHere>;
  /** The talk keys this device's own lock-out left to be stored (`rotated_talk`, rule 383), or null. */
  rotated(): Answer<{ readonly made: TalkMadeHere | null }>;
  /** Those keys are stored: they leave the device's kept record, which is sealed again (`talk_stored`). */
  rotatedStored(): Promise<void>;
  /** The public keys of the secrets a served record holds (`open_talk`). */
  open(record: { readonly id: string; readonly version: number; readonly envelope: Uint8Array }): Answer<{ readonly keys: TalkPublic }>;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array;
}

/** What the look asks beyond the person record and the vault's records. */
export interface TalkRoutes {
  chain(): Promise<readonly Uint8Array[] | undefined>;
  /** Stores a plain head: stored, another's at its place first, or the code of why not (`network` when nothing answered). */
  postHead(head: Uint8Array): Promise<"stored" | "conflict" | { readonly refused: string }>;
  /**
   * Has the backend judge this device's clock (rule 371; backend API spec, rule 86): a request proof made now, on a request that changes
   * nothing. `taken`; `stale` when its time is more than a minute from the backend's; `unknown` for any other answer, or none.
   */
  clock(): Promise<"taken" | "stale" | "unknown">;
}

export interface TalkInput {
  readonly device: TalkDevice;
  readonly target: RecordTarget;
  readonly records: Pick<VaultRecords, "list" | "change">;
  readonly routes: TalkRoutes;
  /**
   * A card number the next card must be past, whatever stands: set where the account's line starts over (rule 357). Left out, a card that
   * stands and whose record opens is enough.
   */
  readonly past?: TalkNumber | undefined;
}

/** The account's newest card, and the record that keeps its keys: what this account signs with and has others seal to (rule 374). */
export interface TalkReady {
  readonly state: "ready";
  readonly number: TalkNumber;
  readonly card: Uint8Array;
  readonly record: { readonly id: string; readonly version: number; readonly envelope: Uint8Array };
}

/**
 * What a look came to. `ready`. `waiting`: not now, with why and how long to wait where it isn't the usual few minutes; a later look goes on.
 * `update`: only a newer build of the app can go on. `clock`: the backend says this phone's date is wrong. `lock_out`: the current epoch of
 * `talk-box` isn't the person's, and every other cause is ruled out (rule 371): only a lock-out ends it. `removed`: another device locked this
 * one out, which is no reason for anything here.
 */
export type TalkLook =
  | TalkReady
  | { readonly state: "waiting"; readonly why: string; readonly again?: number }
  | { readonly state: "update" }
  | { readonly state: "clock" }
  | { readonly state: "lock_out" }
  | { readonly state: "removed" };

/** How often a head or a card another device got in first with is looked at again within one look. */
const TRIES = 3;

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Whether `left` is a newer number than `right` (rule 372): the count of rotations first. */
export function isNewer(left: TalkNumber, right: TalkNumber): boolean {
  return left.rotations > right.rotations || (left.rotations === right.rotations && left.n > right.n);
}

function areKeysOf(keys: TalkPublic, card: TalkPublic): boolean {
  return keys.rotations === card.rotations && keys.n === card.n && same(keys.pk, card.pk) && same(keys.spk, card.spk) && same(keys.apk, card.apk);
}

function waiting(why: string, again?: number): TalkLook {
  return { state: "waiting", why, ...(again === undefined ? {} : { again }) };
}

function ready(keys: TalkPublic, card: Uint8Array, record: TalkReady["record"]): TalkReady {
  return { state: "ready", number: { rotations: keys.rotations, n: keys.n }, card, record };
}

const proverOf =
  (device: TalkDevice): Prove =>
  (request) =>
    device.requestProof({ ...request, account: device.account() });

/** Talk keys whose record is stored and whose card wasn't taken yet. `mayBeOut`: an answer to it never came, so it may be published. */
interface Unsent {
  readonly made: TalkMadeHere;
  readonly mayBeOut: boolean;
}

// Held by nothing more than the run of the app they were made in: the same card goes again after an answer that never came, rather than a new
// record at each look. The secrets are in the record alone; what is held here is public or sealed.
const unsent = new WeakMap<TalkDevice, Unsent>();

async function adopted(input: TalkInput): Promise<true | TalkLook> {
  const chain = await input.routes.chain();
  if (chain === undefined) {
    return waiting("network");
  }
  if (!(await input.device.adoptChain(chain))) {
    // the backend's chain isn't this device's (it is behind, or doesn't keep this device's pin): nothing is judged on either
    return waiting("chain");
  }
  return input.device.ownsIdentity() ? true : { state: "removed" };
}

/** A plain head stored and kept; or what the look comes to. `again` when another device's head took its place, and its chain was taken. */
async function store(input: TalkInput, made: () => AddedHead | undefined, name: string): Promise<true | "again" | TalkLook> {
  if (await input.device.rotationPending().catch(() => true)) {
    // a head in front of a rotation this device made would take its place
    return waiting("rotation");
  }
  if (!(await input.device.dropLapsedAt(input.target))) {
    return waiting("lapsed");
  }
  const head = made();
  if (head === undefined) {
    return waiting(name);
  }
  const posted = await input.routes.postHead(head.head);
  if (posted === "stored") {
    await head.keep();
    return true;
  }
  if (posted !== "conflict") {
    return posted.refused === "network" ? waiting("network") : waiting(posted.refused, REFUSED_WAIT_MS);
  }
  const taken = await adopted(input);
  return taken === true ? "again" : taken;
}

/**
 * Makes sure a talk record can be sealed: the vault, which it is a record of, added before its first record as any device adds it (rule 119),
 * and the first epoch of `talk-box`, only while the last head lists none of the name, whoever put one there (rule 371).
 */
async function sealable(input: TalkInput): Promise<true | TalkLook> {
  const { device } = input;
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const vault = device.vault();
    if (vault === "update") {
      return { state: "update" };
    }
    if (vault === "broken") {
      return waiting("vault", REFUSED_WAIT_MS);
    }
    if (isSealable(device)) {
      return true;
    }
    const stored = await (vault === "none"
      ? store(input, () => device.headAddingVault(), "vault")
      : store(input, () => device.headAddingEpoch(TALK_BOX), "epoch"));
    if (typeof stored === "object") {
      return stored;
    }
  }
  return isSealable(device) ? true : waiting("head_conflict");
}

function isSealable(device: TalkDevice): boolean {
  return device.vault() === "ready" && device.epoch(TALK_BOX) !== "none";
}

/**
 * Why the core made no talk keys (rule 371). An epoch whose KEM this build doesn't know asks for an update. One that starts soon is waited out.
 * An epoch this device's secrets don't give the key of, or a first one that starts further ahead than any honest device lists it, was put there
 * by someone who holds the root key: only a lock-out drops it. That is said only once the chain is read again and still ends at this device's
 * own identity, and the backend took a proof made with this phone's clock.
 */
async function notMade(input: TalkInput, code: string): Promise<TalkLook> {
  const stand = input.device.epoch(TALK_BOX);
  if (code === "unknown_kem" || code === "vault_unsupported" || stand === "unknown_kem") {
    return { state: "update" };
  }
  const ahead = typeof stand === "object" ? stand.ahead : undefined;
  if (code === "no_current_epoch" && (ahead === undefined || ahead <= FAR_AHEAD_MS)) {
    return waiting("epoch_ahead", ahead);
  }
  if (code !== "key_mismatch" && code !== "no_current_epoch") {
    return waiting(code, REFUSED_WAIT_MS);
  }
  const now = await adopted(input);
  if (now !== true) {
    return now;
  }
  const clock = await input.routes.clock();
  if (clock === "taken") {
    return { state: "lock_out" };
  }
  return clock === "stale" ? { state: "clock" } : waiting("network");
}

/** Stores the record of `made`: true once the backend has it at version 1, `gone` when it was deleted or written over since. */
async function storeRecord(input: TalkInput, made: TalkMadeHere): Promise<true | "gone" | TalkLook> {
  const { device, records } = input;
  const put: Applied = await records.change({ op: "put", kind: TALK_KIND, id: made.id, version: 1, envelope: made.envelope }, proverOf(device));
  if (put.ok) {
    return true;
  }
  if (put.code === "version_conflict" && "conflicts" in put) {
    // the record's id is this device's own, drawn at random: a version 1 there is this record, stored before an answer was lost
    return put.conflicts[0]?.version === 1 ? true : "gone";
  }
  return put.code === "network" ? waiting("network") : waiting(put.code, REFUSED_WAIT_MS);
}

/** Deletes a record of this device's own whose card was never published (rule 374), and says whether it is gone. One that stays harms nothing. */
async function letGo(input: TalkInput, id: string): Promise<boolean> {
  const { device, records } = input;
  const gone = await records.change({ op: "delete", kind: TALK_KIND, id, version: 2 }, proverOf(device)).catch(() => undefined);
  return gone !== undefined && (gone.ok || gone.code === "version_conflict");
}

/**
 * A card that wasn't taken: what the look comes to, and what the answer says of the card. `unknown`: no answer came, or none that reads, so it may be
 * published. `later`: refused for the time, a limit, a session or a line that isn't there yet. `refused`: for good, by a backend that takes no such card.
 */
interface NotTaken {
  readonly look: TalkLook;
  readonly card: "unknown" | "later" | "refused";
}

const NO_ANSWER: ReadonlySet<string> = new Set(["network", "unexpected"]);
const FOR_NOW: ReadonlySet<string> = new Set(["rate_limited", "stale_request", "unauthenticated", "no_line"]);

/**
 * What the backend made of a card. `taken`: another card holds its number, or it isn't the next one, so it was never published and its record
 * goes. `behind`: a newer one stands, and this one may have been published before it: its record stays (rule 373).
 */
async function sendCard(input: TalkInput, made: TalkMadeHere): Promise<"stored" | "taken" | "behind" | NotTaken> {
  const put = await putTalkCard(input.target, made.card, proverOf(input.device));
  if (put.ok) {
    return "stored";
  }
  const why = put.detail ?? put.code;
  if (why === "card_taken" || why === "not_next") {
    return "taken";
  }
  if (why === "stale_card") {
    return "behind";
  }
  const again = why === "network" || why === "no_line" ? undefined : REFUSED_WAIT_MS;
  const look = waiting(why, put.retryAfter === undefined ? again : put.retryAfter * 1000);
  if (NO_ANSWER.has(put.code)) {
    return { look, card: "unknown" };
  }
  return { look, card: put.retryAfter !== undefined || FOR_NOW.has(why) ? "later" : "refused" };
}

/**
 * The keys this device's own lock-out made (rule 383), seen through: the record under its one id, the card, and only then the word that both
 * are stored, after which the device's kept record is sealed without them. Undefined when none wait, or when they are done with and the look
 * goes on from what the backend holds.
 */
async function storeRotated(input: TalkInput): Promise<TalkLook | undefined> {
  const { device } = input;
  if (device.vault() === "none") {
    // a lock-out makes keys only for an account that has a talk card, whose record is in the vault
    return undefined;
  }
  let left = device.rotated();
  if (!left.ok && left.code === "no_current_epoch") {
    // the rotation's head listed none of the name, or dropped the one that was there: the first one goes in, and it is asked again
    const listed = await sealable(input);
    if (listed !== true) {
      return listed;
    }
    left = device.rotated();
  }
  if (!left.ok) {
    return notMade(input, left.code);
  }
  if (left.made === null) {
    return undefined;
  }
  const { made } = left;
  const stored = await storeRecord(input, made);
  if (stored === "gone") {
    // This device deleted it before it stopped, since another device's card was taken first: no card goes out for a record that isn't there,
    // and the look goes on from the card that stands.
    await device.rotatedStored();
    return undefined;
  }
  if (stored !== true) {
    return stored;
  }
  const sent = await sendCard(input, made);
  if (typeof sent === "object") {
    // refused for good or not, these keys stay the one set this phone's record keeps, under the one id: no look makes others beside them
    return sent.look;
  }
  if (sent === "taken") {
    await letGo(input, made.id);
  }
  await device.rotatedStored();
  return sent === "stored" ? ready(made.keys, made.card, { id: made.id, version: 1, envelope: made.envelope }) : undefined;
}

/** The record whose keys are `card`'s, among those the vault holds (rule 374). */
async function recordOf(input: TalkInput, card: TalkPublic): Promise<TalkReady["record"] | undefined> {
  for (const record of await input.records.list(TALK_KIND)) {
    const opened = input.device.open(record);
    if (opened.ok && areKeysOf(opened.keys, card)) {
      return record;
    }
  }
  return undefined;
}

/**
 * What becomes of keys whose card wasn't taken: held for the next look of this run, unless the card was refused for good and no answer to it was ever
 * missing. Then it was never published and its record goes (rule 374), as each start of the app would leave one more otherwise.
 */
async function keepOrDrop(input: TalkInput, keys: Unsent, card: NotTaken["card"]): Promise<void> {
  if (card === "refused" && !keys.mayBeOut && (await letGo(input, keys.made.id))) {
    unsent.delete(input.device);
  } else {
    unsent.set(input.device, keys);
  }
}

/** New keys under the number `n`, stored and published. `again` when another card stands there now. */
async function makeNext(input: TalkInput, n: number): Promise<TalkLook | "again"> {
  const { device } = input;
  const can = await sealable(input);
  if (can !== true) {
    return can;
  }
  const held = unsent.get(device);
  // one made in this run whose card had no answer goes again, while its number is still the next and its card still this identity's
  const isGood = held !== undefined && held.made.keys.n === n && device.checkCard(held.made.card).ok;
  const answer = isGood ? { ok: true as const, ...held.made } : device.make(n);
  if (!answer.ok) {
    return notMade(input, answer.code);
  }
  const made: TalkMadeHere = { id: answer.id, envelope: answer.envelope, card: answer.card, keys: answer.keys };
  const stored = await storeRecord(input, made);
  if (stored === "gone") {
    // its id is used up: held on to, every later look of this run would come to the same
    unsent.delete(device);
    return waiting("version_conflict");
  }
  if (stored !== true) {
    return stored;
  }
  // as one that may be out until its answer says otherwise
  unsent.set(device, { made, mayBeOut: true });
  const sent = await sendCard(input, made);
  if (typeof sent === "object") {
    await keepOrDrop(input, { made, mayBeOut: sent.card === "unknown" || (isGood && held.mayBeOut) }, sent.card);
    return sent.look;
  }
  unsent.delete(device);
  if (sent === "stored") {
    return ready(made.keys, made.card, { id: made.id, version: 1, envelope: made.envelope });
  }
  if (sent === "taken") {
    await letGo(input, made.id);
  }
  return "again";
}

/** The look (`lookOnce`), and an answer that never came in the middle of it, which a later look goes on from. */
export async function lookAtTalk(input: TalkInput): Promise<TalkLook> {
  try {
    return await lookOnce(input);
  } catch (error) {
    if (error instanceof BackendUnreachable) {
      return waiting("network");
    }
    throw error;
  }
}

/**
 * The look: the chain read, what a lock-out here left stored, then the account's newest card checked against this device's own chain. With the
 * record that keeps its keys, the account is ready. With no card under the identity it has now, the first one is made; with one whose record
 * isn't found, the next. An account with no line has none (the backend API spec, rule 236).
 */
async function lookOnce(input: TalkInput): Promise<TalkLook> {
  const early = await begin(input);
  if (early !== undefined) {
    return early;
  }
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    const stands = await standing(input);
    if ("state" in stands) {
      return stands;
    }
    const made = await makeNext(input, stands.next);
    if (made !== "again") {
      return made;
    }
  }
  return waiting("card_taken");
}

/**
 * The look at the keys this device's own lock-out made (rule 383) and nothing else: the chain read, and those keys seen through. It never makes a
 * first card nor a next one, so it is the whole look on the computer that hosts the person's Sylo, which signs no line statement (rule 357) and
 * whose lock-out still owes the card (core/device/this-device.ts). When none wait, the card that stands is told with its record, as a look tells
 * it, so a stop after those keys were stored and before their card was noted loses nothing; undefined when none stands. A card that isn't past
 * `past` is never told: after a line started over, a chat that has the card from before takes it with the new line no more (the chats spec, rule 18),
 * and the next is a phone's to make (rule 54.5). The home computer keeps no `past` of its own, and why the card it tells then harms nothing is said at
 * ./talk-owed.ts `lookAtOwedAndNote`.
 */
export async function lookAtRotated(input: TalkInput): Promise<TalkLook | undefined> {
  try {
    const left = await rotatedHere(input);
    if (left !== undefined) {
      return left.state === "ready" && !isPast(left.number, input.past) ? undefined : left;
    }
    const stands = await standing(input);
    return "state" in stands && stands.state === "ready" ? stands : undefined;
  } catch (error) {
    if (error instanceof BackendUnreachable) {
      return waiting("network");
    }
    throw error;
  }
}

/** What keeps a look from going on, or the keys a lock-out here made, stored just now; undefined when none wait. */
async function rotatedHere(input: TalkInput): Promise<TalkLook | undefined> {
  if (await input.device.rotationPending().catch(() => true)) {
    return waiting("rotation");
  }
  const chain = await adopted(input);
  if (chain !== true) {
    return chain;
  }
  if (input.device.vault() === "update") {
    return { state: "update" };
  }
  return storeRotated(input);
}

/** What a look does before it reads the account's card: what keeps it from going on, or a lock-out's own keys stored just now. */
async function begin(input: TalkInput): Promise<TalkLook | undefined> {
  const left = await rotatedHere(input);
  return left?.state === "ready" && !isPast(left.number, input.past) ? undefined : left;
}

/**
 * The newest card the backend serves with the record that keeps its keys, or the number the next one takes. The card is read first, then the
 * records: a device stores a record before its card, so the record of a card read here is there to be found.
 */
async function standing(input: TalkInput, isReadAgain = false): Promise<TalkLook | { readonly next: number }> {
  const served = await readOwnRecord(input.target, input.device.account());
  if (!served.ok) {
    return waiting(served.code, served.retryAfter === undefined ? undefined : served.retryAfter * 1000);
  }
  if (served.line.length === 0) {
    return waiting("no_line");
  }
  if (served.talk === undefined) {
    return { next: 1 };
  }
  const card = input.device.checkCard(served.talk);
  if (!card.ok) {
    return waiting(card.code);
  }
  if (!isPast(card, input.past)) {
    return { next: card.n + 1 };
  }
  const record = await recordOf(input, card);
  if (record !== undefined) {
    return ready(card, served.talk, record);
  }
  if (isReadAgain) {
    return { next: card.n + 1 };
  }
  // its box may be under an epoch another device added since the chain was read: looked for once more on the newest chain
  const chain = await adopted(input);
  return chain === true ? standing(input, true) : chain;
}

function isPast(number: TalkNumber, past: TalkNumber | undefined): boolean {
  return past === undefined || isNewer(number, past);
}
