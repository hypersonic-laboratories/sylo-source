// Putting the account's recovery words on record (crypto objects spec, rules 330 and 343; backend API spec, rule 196): a head that commits
// the words' signing key, under this device's trusted `biometric` key, posted with the wrap those words open in the one request. From
// then on the words can sign "Remove and lock out", the wrap they open can't be swapped under them, and a new face or finger on the one
// phone no longer leaves the account with no trusted signer. Only a phone's native core makes such a head.
//
// A person commits by saving recovery words in Settings.
import { type LineChecked, type LineSource, lineFrom, type OnLine } from "../people/own-line.ts";
import type { RotationRoutes } from "./backend.ts";
import type { RotatingDevice } from "./device.ts";

/** A head that commits recovery words, signed and not yet sent, or why there is none (a dismissed check is `cancelled`). */
export type SignedCommit =
  | {
      readonly ok: true;
      readonly head: Uint8Array;
      /** On an account that has a line: the `set` statement that states the head, sent with it in the one request (crypto objects spec, rule 357). */
      readonly line?: Uint8Array;
      readonly keep: () => Promise<void>;
    }
  | { readonly ok: false; readonly code: string };

/** This device as a commitment needs it: core/device/app-device.ts implements it; the tests stand in. */
export interface CommittingDevice {
  /** Whether this device's chain commits a recovery signing key already. */
  commitsRecovery?(): boolean;
  /** This device's account, and the core's check of a served line against its own chain (crypto objects spec, rule 358). */
  account?(): Uint8Array;
  checkLine?(statements: readonly Uint8Array[]): LineChecked;
  /** This device's part in a rotation: its signers say whether its `biometric` key is trusted, which a first commitment needs. */
  rotating?(): RotatingDevice | undefined;
  signRecoveryCommit?(input: { readonly words: string; readonly wrap: Uint8Array }, prompt: string, line?: OnLine): Promise<SignedCommit>;
  /** Whether `words` open `wrap` and give this account's root key (crypto objects spec, rule 90). */
  opensWrap?(words: string, wrap: Uint8Array): boolean;
  adoptChain?(heads: readonly Uint8Array[]): Promise<boolean>;
}

export type Committed = { readonly ok: true } | { readonly ok: false; readonly code: string };

/**
 * Where an account's recovery words stand on this device: `committed`, on record; `due`, not on record, and this device can put them
 * there; `unable`, not on record, and nothing on this device may sign for them (a browser, the desktop app, a device with no trusted
 * `biometric` key).
 */
export type Commitment = "committed" | "due" | "unable";

/** Another head landing between the read and the post: signed again on top of it, this many times at most. */
const ATTEMPTS = 3;

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Whether this device can commit recovery words now: a phone whose own `biometric` key the chain trusts and the phone opens. */
export function canCommit(device: CommittingDevice, isPhone: boolean): boolean {
  const signers = isPhone && device.signRecoveryCommit !== undefined ? device.rotating?.()?.signers() : undefined;
  return signers !== undefined && !("blocked" in signers) && signers.biometric;
}

export function commitmentOf(device: CommittingDevice | undefined, isPhone: boolean): Commitment {
  if (device?.commitsRecovery?.() === true) {
    return "committed";
  }
  return device !== undefined && canCommit(device, isPhone) ? "due" : "unable";
}

/** Posts one signed head with its wrap: kept once the backend holds it (an answer that was lost may still have been a head stored), `again` when another head took its place. */
async function sendCommit(
  input: { readonly routes: RotationRoutes; readonly chain: () => Promise<readonly Uint8Array[] | undefined>; readonly wrap: Uint8Array },
  signed: Extract<SignedCommit, { ok: true }>,
): Promise<Committed | "again"> {
  const posted = await input.routes.postHead(signed.head, input.wrap, signed.line === undefined ? undefined : { line: signed.line });
  if (typeof posted === "object") {
    return { ok: false, code: posted.refused === "bundle_refused" && posted.detail !== undefined ? posted.detail : posted.refused };
  }
  if (posted === "stored" || (await input.chain())?.some((head) => same(head, signed.head)) === true) {
    await signed.keep();
    return { ok: true };
  }
  return posted === "network" ? { ok: false, code: "network" } : "again";
}

/**
 * Commits `words`, which open `wrap`: the chain read first, so the head follows the newest; the head signed after the `biometric` key's
 * check, which shows `prompt`; then posted with the wrap's bytes, even where the head before names the same wrap (rule 196). A head whose
 * answer was lost is looked for in the backend's chain before anything is signed again.
 */
export async function commitWords(input: {
  readonly device: CommittingDevice;
  readonly routes: RotationRoutes;
  /** Every head the backend stores, or undefined when it didn't answer. */
  readonly chain: () => Promise<readonly Uint8Array[] | undefined>;
  readonly words: string;
  readonly wrap: Uint8Array;
  readonly prompt: string;
  /** A first commitment only: on a chain that turns out to commit a key already, nothing is signed and the answer is ok. */
  readonly onlyFirst?: boolean;
  /** Takes the account's served line, checked, before the head is signed, where the build reads one (`RELEASE.peers`). */
  readonly line?: LineSource;
}): Promise<Committed> {
  const { device } = input;
  if (device.signRecoveryCommit === undefined) {
    return { ok: false, code: "unavailable_here" };
  }
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const chain = await input.chain();
    if (chain === undefined) {
      return { ok: false, code: "network" };
    }
    await device.adoptChain?.(chain);
    // Another of the person's devices may have put words on record since this one last read the chain: there is then nothing to commit,
    // and committing these would replace words the person already has.
    if (input.onlyFirst === true && device.commitsRecovery?.() === true) {
      return { ok: true };
    }
    const sent = await signAndSend({ ...input, sign: device.signRecoveryCommit.bind(device) }, attempt === ATTEMPTS - 1);
    if (sent !== "again") {
      return sent;
    }
  }
  return { ok: false, code: "head_conflict" };
}

/**
 * One try's second half: the served line taken where the build reads one, the head signed on it, and both sent. `again` when another
 * head took its place, or when the line doesn't state the chain and tries are left: a head may have landed between the two reads.
 */
async function signAndSend(
  input: Parameters<typeof commitWords>[0] & { readonly sign: NonNullable<CommittingDevice["signRecoveryCommit"]> },
  isLast: boolean,
): Promise<Committed | "again"> {
  const taken = await lineFrom(input.line);
  if (taken !== undefined && !taken.ok) {
    return taken.code === "line_mismatch" && !isLast ? "again" : { ok: false, code: taken.code };
  }
  const signed = await input.sign({ words: input.words, wrap: input.wrap }, input.prompt, taken?.line);
  return signed.ok ? sendCommit(input, signed) : signed;
}

/**
 * Commits words the account already has, as the person gave them or as the phone's saved Emergency Kit holds them: the wrap the backend
 * serves must open with them first (rule 330), so the words put on record are the ones that really recover.
 */
export async function commitExisting(input: Omit<Parameters<typeof commitWords>[0], "wrap" | "onlyFirst">): Promise<Committed> {
  const chain = await input.chain();
  if (chain !== undefined) {
    await input.device.adoptChain?.(chain);
  }
  if (input.device.commitsRecovery?.() === true) {
    return { ok: true };
  }
  const served = await input.routes.wrap();
  if (served === "network") {
    return { ok: false, code: "network" };
  }
  if (served === null) {
    return { ok: false, code: "no_wrap" };
  }
  if (input.device.opensWrap?.(input.words, served) !== true) {
    return { ok: false, code: "words_mismatch" };
  }
  return commitWords({ ...input, wrap: served, onlyFirst: true });
}
