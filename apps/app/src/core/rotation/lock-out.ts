// "Remove and lock out" on the device it keeps (crypto objects spec, rules 336 to 343; backend API spec, rules 195 to 202). A rotation gives
// the account a new root key at once: this device signs it with a trusted signer (its `biometric` key, or the recovery words), stays, and
// every other device and browser pairs again. There is no pending state and no undo.
//
// The order is rule 340's, and a stop anywhere loses nothing: the chain is read first, so the rotation follows the newest head; the core
// makes the new root key and the head, kept on this device beside the old key before anything is sent; the head and its wrap go to the
// backend in one request; only once this device's own verified chain holds the head does it take the new key as its own, wipe the old
// one, and send the head to both objects.
//
// What the backend answers decides nothing but whether to look again. The new root key is wiped only once this device's verified chain
// holds another head at the rotation head's place, since then the head can never land; a refusal, an error or a lost answer leaves both
// keys and the head here, to post again as the same bytes with nobody asked twice. Otherwise a backend that stored the head and answered
// an error would leave an account whose new root key no device holds.

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DevicesRoutes } from "../devices/backend.ts";
import type { DevicesDevice } from "../devices/device.ts";
import { pushHead } from "../devices/removal.ts";
import { type LineSource, lineFrom } from "../people/own-line.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { afterOf, keepAfter, readAfter } from "./after.ts";
import type { RotationRoutes } from "./backend.ts";
import type { PendingRotation, RotatingDevice, RotationPlan, RotationSigners } from "./device.ts";

/** What the person chose on the screen: who signs, and the words, typed or made new. */
export interface LockOutChoice {
  readonly way: "biometric" | "words";
  /** The recovery words as typed and read (core/recovery/words.ts); absent when new ones are made, or none are needed. */
  readonly words?: string;
  /** New words in the same head, shown once afterwards: the person can't give the old ones. Only with `way: "biometric"`. */
  readonly newWords?: boolean;
}

/**
 * What a lock-out came to. `done`: the rotation is stored, this device holds the new root key alone, and both objects took the head.
 * `pending`: the same, but an object has yet to take the head, which this device keeps sending. `unfinished`: stored, and an object holds a
 * branch no rotation replaces (crypto objects rule 341), which only a pin reset clears. `words` are new recovery words to show once;
 * `wordsLost` says the rotation made new words and this run of the app no longer holds them (it stopped in between), so they are made again.
 * Or why nothing changed, a code; `kept` says a signed rotation is still on this device and goes again with no new check, and `retryAfter`
 * how many seconds a held chain asks to wait.
 */
export type LockedOut =
  | { readonly ok: true; readonly state: "done" | "pending" | "unfinished"; readonly words?: string; readonly wordsLost?: true }
  | { readonly ok: false; readonly code: string; readonly kept?: boolean; readonly retryAfter?: number };

export interface LockOutInput {
  /** This device as the device list holds it: its chain, and its part in a rotation. */
  readonly device: DevicesDevice;
  readonly routes: DevicesRoutes;
  readonly rotation: RotationRoutes;
  readonly store: DeviceStore;
  /** Opens this device again from what it keeps, after it took the new root key: the same phone, under its new id. */
  readonly reopen: () => Promise<DevicesDevice | undefined>;
  readonly now: () => number;
  /**
   * New recovery words a rotation made, held in memory from the moment the core gives them until the person has seen them: `hold` takes
   * them, `held` gives them back to whichever try finishes the rotation. Never written anywhere.
   */
  readonly words?: { hold(words: string): void; held(): string | undefined };
  /**
   * Takes the account's served line, checked, just before a rotation is made (crypto objects spec, rule 357), where the build reads one
   * (`RELEASE.peers`): the rotation is then made with its handoff and the new card. Left out, a rotation is made as it always was.
   */
  readonly line?: LineSource;
  /**
   * Told when a rotation's head was stored and the new card that went with it wasn't (`rate_limited`, `no_line` and the like), or the
   * answer didn't say: the card is published again by the look at the account's line and card (crypto objects spec, rule 348).
   */
  readonly cardOwed?: () => void;
  /**
   * Told the code when a lock-out signed on a served line that isn't the one this device remembered (`line_swapped`, `stale_line`,
   * `not_yet_valid`): recorded, never shown as a prompt.
   */
  readonly lineMismatch?: (code: string) => void;
}

/** A plain head that lands between the read and the post is rotated on top of (rule 340, step 8), this many times at most. */
const ATTEMPTS = 3;
/** The core's codes for typed words that aren't the account's (crypto objects spec, rules 30, 90 and 340). */
const WORDS_MISMATCH: ReadonlySet<string> = new Set(["key_mismatch", "bad_checksum", "wrong_recipient", "open_failed", "wrong_context", "invalid_words"]);

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

type Planned = { readonly ok: true; readonly plan: RotationPlan } | { readonly ok: false; readonly code: string };
const NEW_WORDS: Planned = { ok: true, plan: { authority: "biometric", newWords: true } };

/**
 * The plan the core is given (rule 340, step 5), from the person's choice and what the account has: with a key committed the typed words
 * must give it, or a `biometric` signer makes new ones; with none committed and a wrap on the account, the typed words must open that wrap,
 * or new ones are made; with neither, new words are made, so the account has words that open something from then on.
 */
async function planFor(signers: RotationSigners, choice: LockOutChoice, rotation: RotationRoutes): Promise<Planned> {
  const typed = (authority: "biometric" | "words", wrap?: Uint8Array): Planned =>
    choice.words === undefined
      ? { ok: false, code: "words_needed" }
      : { ok: true, plan: { authority, words: choice.words, ...(wrap === undefined ? {} : { wrap }) } };
  if (choice.way === "words") {
    // The words sign a rotation only when their key is committed (rule 340, step 1).
    return signers.committed ? typed("words") : { ok: false, code: "no_signer" };
  }
  if (!signers.biometric) {
    return { ok: false, code: "no_signer" };
  }
  if (choice.newWords === true) {
    return NEW_WORDS;
  }
  if (signers.committed) {
    return typed("biometric");
  }
  const served = await rotation.wrap();
  if (served === "network") {
    return { ok: false, code: "network" };
  }
  // No wrap to open: none on the account, or one a head names that the backend no longer serves. Only new words leave words that work.
  return served === null ? NEW_WORDS : typed("biometric", served);
}

/** How a stored rotation stands, from what both objects made of its head. */
const STATE_OF = { taken: "done", forked: "unfinished", pending: "pending" } as const;
/** How often this device is opened again after it took the new root key, before the next look is left to do it. */
const REOPENS = 3;

/**
 * Where a kept rotation head stands in this device's own verified chain: `held`, the chain holds it; `lost`, the chain holds another
 * head at its place, so it can never land; `open`, the chain ends before it.
 */
function placeOfHead(device: DevicesDevice, head: Uint8Array): "held" | "lost" | "open" {
  const placed = device.headOf(head);
  const there = placed === undefined ? undefined : device.heads()[placed.seq];
  if (there === undefined) {
    return "open";
  }
  return same(there, head) ? "held" : "lost";
}

/** Reads the backend's chain and takes it when it verifies and keeps this device's pin; false when it wasn't read or wasn't taken. */
async function readChain(input: LockOutInput): Promise<boolean> {
  const chain = await input.routes.chain();
  return chain.ok && (await input.device.adoptChain(chain.value));
}

async function reopened(input: LockOutInput): Promise<DevicesDevice | undefined> {
  for (let tries = 0; tries < REOPENS; tries += 1) {
    const device = await input.reopen().catch(() => undefined);
    if (device !== undefined) {
      return device;
    }
  }
  return undefined;
}

/**
 * This device's verified chain holds the rotation's head: the note of it is kept first, so nothing after can lose that it happened; then
 * the device takes the new root key and wipes the old (rule 340, step 7), is opened again under its new id, and only then sends the head
 * to both objects (step 9), which close what the removed devices held. A device that didn't open again is left to the next look.
 */
async function finish(input: LockOutInput, turning: RotatingDevice, pending: PendingRotation): Promise<LockedOut> {
  const at = input.now();
  const words = pending.newWords === true ? input.words?.held() : undefined;
  const wordsUnseen = pending.newWords === true ? { wordsUnseen: true as const } : {};
  const account = encodeBase64url(input.device.account());
  await keepAfter(input.store, { at, unsent: pending.head, ...wordsUnseen, account });
  // A swap that never began (the phone's store wouldn't take its note) changed nothing: the note of the rotation goes back, both keys
  // wait, and the next try takes it up. A swap that throws part way is another matter: the new key may be in the vault already, so the
  // throw goes on up with the note left as it is, and the next look sends the head it names.
  if (!(await turning.complete())) {
    await keepAfter(input.store, undefined).catch(() => undefined);
    return { ok: false, code: "network", kept: true };
  }
  const device = await reopened(input);
  const placed = device?.headOf(pending.head);
  const pushed = device === undefined || placed === undefined ? "pending" : await pushHead(device, input.routes, { head: pending.head, ...placed });
  if (pushed !== "pending") {
    await keepAfter(input.store, { at, ...wordsUnseen, account });
  }
  const lost = pending.newWords === true && words === undefined ? { wordsLost: true as const } : {};
  return { ok: true, state: STATE_OF[pushed], ...(words === undefined ? {} : { words }), ...lost };
}

/**
 * Sees a kept rotation through as far as it goes now (rule 340, steps 7 and 8). The chain is read and judged first; the head is posted
 * only while the chain ends before it; and whatever the backend answers, the chain is read again and decides. `lost` when another head
 * holds its place: the new root key is wiped then, and only then. Anything else leaves the rotation kept, to go again.
 */
async function settle(input: LockOutInput, turning: RotatingDevice, pending: PendingRotation): Promise<LockedOut | "lost"> {
  const judged = async (): Promise<LockedOut | "lost" | undefined> => {
    const place = placeOfHead(input.device, pending.head);
    if (place === "held") {
      return finish(input, turning, pending);
    }
    if (place === "lost") {
      await turning.abandon();
      return "lost";
    }
    return undefined;
  };
  await readChain(input);
  const before = await judged();
  if (before !== undefined) {
    return before;
  }
  // The handoff and the new card were kept with the new root key, and go with the head in the one request (rule 340, step 7): the
  // backend stores the head and its handoff together or neither, so nothing here ever sends the head alone.
  const cardAnswered = (answer: string | undefined): void => {
    if (answer !== "stored") {
      // never a reason to fail the head: the card goes again by itself
      input.cardOwed?.();
    }
  };
  const company = pending.handoff === undefined && pending.card === undefined ? undefined : { line: pending.handoff, card: pending.card, cardAnswered };
  const posted = await input.rotation.postHead(pending.head, pending.wrap, company);
  const isRead = await readChain(input);
  const after = await judged();
  if (after !== undefined) {
    return after;
  }
  if (posted === "stored" || posted === "network" || !isRead) {
    // Not in the chain this device could read, whatever was answered: both keys wait, and the same bytes go again.
    return { ok: false, code: "network", kept: true };
  }
  if (posted === "conflict") {
    return { ok: false, code: "head_conflict", kept: true };
  }
  const code = posted.refused === "bundle_refused" && posted.detail !== undefined ? posted.detail : posted.refused;
  return { ok: false, code, kept: true, ...(posted.retryAfter === undefined ? {} : { retryAfter: posted.retryAfter }) };
}

/**
 * Another head holds the place of this device's rotation (rule 340, step 8). A rotation of the person's from another device removed this
 * one, which is then signed out and pairs again (`locked_out`); a plain head leaves this device to rotate again on top of it (`again`).
 */
function afterLost(input: LockOutInput): "again" | LockedOut {
  return input.device.lockedOut?.() === true ? { ok: false, code: "locked_out" } : "again";
}

/**
 * Sees through a rotation this device kept and didn't finish (a crash, a lost connection), and the head either object has yet to take.
 * Undefined when nothing was left. Run before anything judges this device by a newer chain: while a rotation of its own is kept, a chain
 * that no longer lists its old id is its own doing, not its removal.
 */
export async function resumeLockOut(input: LockOutInput): Promise<LockedOut | undefined> {
  const turning = input.device.rotation?.();
  const pending = await turning?.pending();
  if (turning === undefined || pending === undefined) {
    return resend(input);
  }
  // whatever the note says, the chain is read: the swap happens on this device's own verified chain holding the head, and nothing less
  const settled = await settle(input, turning, pending);
  if (settled !== "lost") {
    return settled;
  }
  const after = afterLost(input);
  return after === "again" ? { ok: false, code: "head_conflict" } : after;
}

/** Sends again the head of a finished rotation that either object has yet to take (rule 340, step 9). Undefined when none is kept. */
async function resend(input: LockOutInput): Promise<LockedOut | undefined> {
  // only this account's: a phone that is on another account by now sends nothing of the one it rotated
  const after = afterOf(await readAfter(input.store), encodeBase64url(input.device.account()));
  if (after?.unsent === undefined) {
    return undefined;
  }
  const placed = input.device.headOf(after.unsent);
  const pushed = placed === undefined ? "forked" : await pushHead(input.device, input.routes, { head: after.unsent, ...placed });
  if (pushed !== "pending") {
    // `at` 0 is a note the person already put away, kept only for its head: it goes with it.
    const { unsent: _sent, ...rest } = after;
    await keepAfter(input.store, after.at === 0 && after.wordsUnseen !== true ? undefined : rest);
  }
  return { ok: true, state: STATE_OF[pushed] };
}

/** Whether this device's chain is the served one with heads after it: the backend is behind, and takes them at the next look. */
function isAhead(held: readonly Uint8Array[], served: readonly Uint8Array[]): boolean {
  return served.length <= held.length && served.every((head, index) => same(head, held[index] ?? new Uint8Array()));
}

/** The device's code for a rotation it didn't make, as this flow tells it. */
function madeCode(code: string): string {
  if (WORDS_MISMATCH.has(code)) {
    return "words_mismatch";
  }
  return { home_mismatch: "home_elsewhere", unknown_key: "no_signer" }[code] ?? code;
}

/**
 * One try: the chain read, so the rotation follows the newest head; who signs, checked; the head made and posted. `again` when a plain
 * head took its place, for another try on top of it.
 */
async function attempt(input: LockOutInput, turning: RotatingDevice, choice: LockOutChoice, prompt: string): Promise<LockedOut | "again"> {
  // Offline, nothing is signed: a rotation on a chain this device only thinks is the newest would lose to the head it missed.
  const chain = await input.routes.chain();
  if (!chain.ok) {
    // a session that ended (a phone another device removed has none left) is said as that: the person signs in again first
    return { ok: false, code: chain.code === "unauthenticated" ? "unauthenticated" : "network" };
  }
  if (!(await input.device.adoptChain(chain.value)) && !isAhead(input.device.heads(), chain.value)) {
    // The backend's chain doesn't keep this device's pin, and isn't simply behind it: a rotation signed on this device's chain could
    // never land on that one. Nothing is signed.
    return { ok: false, code: "head_conflict" };
  }
  if (input.device.lockedOut?.() === true) {
    return { ok: false, code: "locked_out" };
  }
  const signers = turning.signers();
  if ("blocked" in signers) {
    return { ok: false, code: signers.blocked };
  }
  if (signers.homeElsewhere) {
    return { ok: false, code: "home_elsewhere" };
  }
  const planned = await planFor(signers, choice, input.rotation);
  if (!planned.ok) {
    return planned;
  }
  // On an account that has a line the rotation is made with its handoff: the served line is read and checked first, and the core
  // checks it again before it makes anything. A line that isn't read or doesn't pass signs nothing.
  return make(input, turning, planned.plan, prompt);
}

/** The rotation made, kept and seen through as far as it goes now (rule 340, steps 4 to 8), from a plan the person's choice gave. */
async function make(input: LockOutInput, turning: RotatingDevice, plan: RotationPlan, prompt: string): Promise<LockedOut | "again"> {
  // A lock-out is not held to the line this device remembers: ending a thief's access comes first. Whatever line the core verifies is
  // signed on, and none served is a rotation with no handoff. Only a line that couldn't be read, or that the core refuses, stops it.
  const taken = await lineFrom(input.line, true);
  if (taken !== undefined && !taken.ok) {
    return { ok: false, code: taken.code };
  }
  // An account with a talk card has its next talk keys made with the new root key, where this build keeps them (rule 383).
  const talk = taken?.talk === undefined ? {} : { talk: true as const };
  const made = await turning.begin(taken === undefined ? plan : { ...plan, line: taken.line, ...talk }, prompt);
  if (!made.ok) {
    // nothing was signed: what this device remembers of its line is as it was, and nothing is reported
    return { ok: false, code: madeCode(made.code) };
  }
  // Signed, and the new key kept: only now does this device remember the line it signed on in place of the one before, and record
  // that they differed. Starting a lock-out and dismissing its check, or typing wrong words, changes neither.
  await taken?.remember?.().catch(() => undefined);
  if (taken?.mismatch !== undefined) {
    input.lineMismatch?.(taken.mismatch);
  }
  if (made.words !== undefined) {
    input.words?.hold(made.words);
  }
  const pending = (await turning.pending()) ?? { head: made.head, wrap: made.wrap, stage: "made" as const };
  const settled = await settle(input, turning, pending);
  return settled === "lost" ? afterLost(input) : settled;
}

/** Removes every other device and browser from the account and locks them out, keeping this device: what came of it, or why nothing changed. */
export async function lockOut(input: LockOutInput, choice: LockOutChoice, prompt: string): Promise<LockedOut> {
  const turning = input.device.rotation?.();
  if (turning === undefined) {
    return { ok: false, code: "unavailable_here" };
  }
  // A rotation kept from before goes first, with no new check: its head may already be stored. While it is kept and its place in the
  // chain is still open, no other is made: this device holds one new root key at a time.
  if ((await turning.pending()) !== undefined) {
    const resumed = await resumeLockOut(input);
    if (resumed !== undefined && (resumed.ok || resumed.kept === true || resumed.code !== "head_conflict")) {
      return resumed;
    }
  }
  for (let tries = 0; tries < ATTEMPTS; tries += 1) {
    const tried = await attempt(input, turning, choice, prompt);
    // A line that doesn't state the chain may be a head that landed between the two reads: read again, while tries are left.
    const isBehind = tried !== "again" && !tried.ok && tried.code === "line_mismatch" && tried.kept !== true && tries < ATTEMPTS - 1;
    if (tried !== "again" && !isBehind) {
      return tried;
    }
  }
  return { ok: false, code: "head_conflict" };
}
