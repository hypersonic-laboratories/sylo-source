// What a phone keeps of a rotation it made and hasn't seen through (crypto objects spec, rule 340, step 7), and the one place any of it
// is ever deleted.
//
// The new root key is sealed to the device's vault key and stored beside the vault it opens from, under the same tag. That stored item
// describes itself: in front of the sealed key it carries, in the clear, whose it is (the account, the tag), the rotation head and its
// wrap, and whether the rotation made new recovery words; and, on an account that has a line (rule 357), the rotation's handoff and the
// new card, which go to the backend with the head in the one request. None of that is secret: the head is public, the wrap is what the
// backend stores, and the handoff and the card are what it serves. So a new key found on the phone is never "nothing pending", whatever
// became of anything else: the rotation is taken up again from the key's own description. The record under the device's slot is only
// a cache of one fact, that the head was seen stored, and its loss, a stale copy, or another device's copy changes nothing.
//
// Deleting is `dropRotation`'s alone, and it wants a reason it can check: the new key was copied over the vault and read back; this
// device's verified chain holds another head at the rotation head's place; the account itself is deleted; or the person left the server
// this phone kept the account for anyway, having confirmed that this phone's keys for it go (the last two check nothing). Nothing else in the app
// erases a new key or a record (rotation-keep.guard.test.ts fails a change that does). A key erased while its head
// may already be stored leaves an account whose root key nobody holds, which is why no path but this one may erase.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import type { PendingRotation } from "../rotation/device.ts";
import type { PlatformKeys } from "./key-store.ts";

/** Whose a kept rotation is: the account, and the tag its device's keys are under, which a rotation's new id leaves as they were. */
export interface RotationOwner {
  readonly account: string;
  readonly tag: string;
}

/** Where a device keeps its rotation: its store and slot, its platform keys, and who it is. */
export interface KeptAt {
  readonly store: DeviceStore;
  readonly slot: string;
  readonly keys: PlatformKeys;
  readonly owner: RotationOwner;
}

/** A new key or a record that is there and doesn't read: never taken for none. */
export class RotationUnread extends Error {
  override readonly name = "RotationUnread";
  readonly code = "rotation_unread";
}

/** A deletion asked for without what proves it may go: nothing was deleted. */
export class RotationKept extends Error {
  override readonly name = "RotationKept";
  readonly code = "rotation_kept";
}

/** The vault a platform device opens from. */
export function vaultName(tag: string): string {
  return `sylo.vault.${tag}`;
}

/** Where a vault sealed again is written first (`rewriteVault`), beside the one it takes the place of. */
export function againName(tag: string): string {
  return `${vaultName(tag)}.again`;
}

/** Writes `bytes` under `name` and reads them back. A phone's write isn't atomic: one that throws may have left nothing there, or part of it. */
function storeWhole(keys: PlatformKeys, name: string, bytes: Uint8Array): void {
  keys.store(name, bytes);
  const written = keys.load(name);
  if (written === undefined || !same(written, bytes)) {
    throw new Error("what the key store took didn't read back");
  }
}

/**
 * Writes the same device's vault over the one kept under `tag`. After a lock-out the vault is the account's only root key on this phone, and the write
 * isn't atomic: so the new one is written beside it first, and goes only once the vault reads back. Never while the copy may be the only record that
 * opens: the caller sees to a copy a stop or a refused write left first (`mendVault`).
 */
export function rewriteVault(keys: PlatformKeys, tag: string, vault: Uint8Array): void {
  storeWhole(keys, againName(tag), vault);
  storeWhole(keys, vaultName(tag), vault);
  dropCopy(keys, tag);
}

/**
 * Writes the vault under `tag` from `copy`, the record beside it, which the caller opened where the vault itself didn't. The copy is never written: it
 * goes once the vault reads back, and a write that throws leaves it as it was. Nothing is written where the copy went meanwhile (a device forgotten).
 */
export function mendVault(keys: PlatformKeys, tag: string, copy: Uint8Array): void {
  const there = keys.load(againName(tag));
  if (there === undefined || !same(there, copy)) {
    throw new Error("the copy to mend from is gone");
  }
  storeWhole(keys, vaultName(tag), copy);
  dropCopy(keys, tag);
}

/** Erases the copy beside a vault that opens or was read back. One that stays costs nothing: it goes at a later open. */
export function dropCopy(keys: PlatformKeys, tag: string): void {
  try {
    keys.erase(againName(tag));
  } catch {
    // the vault is whole, which is what counts
  }
}

/** Where a platform device's new root key is sealed, beside the vault it opens from, until its rotation head is seen through. */
function nextVaultName(tag: string): string {
  return `${vaultName(tag)}.next`;
}

/** Where a device kept in `slot` caches that its rotation head was seen stored. */
function recordKey(slot: string): string {
  return `${slot}.rotation`;
}

const MAGIC = Uint8Array.of(0x53, 0x59, 0x52, 0x31);

function same(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

interface Next {
  readonly owner: RotationOwner;
  readonly head: Uint8Array;
  readonly wrap: Uint8Array | undefined;
  readonly newWords: boolean;
  /** The rotation's handoff, the line statement that goes with the head (rule 357); none on an account with no line. */
  readonly handoff: Uint8Array | undefined;
  /** The card of the `peers` rotation epoch, signed by the new identity (rule 348); none on an account with no line. */
  readonly card: Uint8Array | undefined;
  /** The sealed new root key, as the vault takes it. */
  readonly vault: Uint8Array;
}

/** The stored item: `SYR1`, the description's length (4 bytes, big-endian), the description as JSON, then the sealed key. */
function encodeNext(next: Next): Uint8Array {
  const about = new TextEncoder().encode(
    JSON.stringify({
      account: next.owner.account,
      tag: next.owner.tag,
      head: encodeBase64url(next.head),
      ...(next.wrap === undefined ? {} : { wrap: encodeBase64url(next.wrap) }),
      ...(next.newWords ? { newWords: true } : {}),
      ...(next.handoff === undefined ? {} : { handoff: encodeBase64url(next.handoff) }),
      ...(next.card === undefined ? {} : { card: encodeBase64url(next.card) }),
    }),
  );
  const out = new Uint8Array(8 + about.length + next.vault.length);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, about.length);
  out.set(about, 8);
  out.set(next.vault, 8 + about.length);
  return out;
}

function decodeNext(bytes: Uint8Array): Next {
  const unread = (): never => {
    throw new RotationUnread("the new root key kept here doesn't read");
  };
  if (bytes.length < 8 || !same(bytes.subarray(0, 4), MAGIC)) {
    return unread();
  }
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4);
  if (8 + length > bytes.length) {
    return unread();
  }
  let about: unknown;
  try {
    about = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length)));
  } catch {
    return unread();
  }
  const member = (name: string): unknown => (typeof about === "object" && about !== null ? Reflect.get(about, name) : undefined);
  const [account, tag, head, wrap] = [member("account"), member("tag"), member("head"), member("wrap")];
  const [handoff, card] = [member("handoff"), member("card")];
  const headBytes = typeof head === "string" ? decodeBase64url(head) : undefined;
  const wrapBytes = typeof wrap === "string" ? decodeBase64url(wrap) : undefined;
  const handoffBytes = typeof handoff === "string" ? decodeBase64url(handoff) : undefined;
  const cardBytes = typeof card === "string" ? decodeBase64url(card) : undefined;
  if (typeof account !== "string" || typeof tag !== "string" || headBytes === undefined || (wrap !== undefined && wrapBytes === undefined)) {
    return unread();
  }
  // A handoff that is there and doesn't read is never taken for none: its head would go without its statement.
  if ((handoff !== undefined && handoffBytes === undefined) || (card !== undefined && cardBytes === undefined)) {
    return unread();
  }
  return {
    owner: { account, tag },
    head: headBytes,
    wrap: wrapBytes,
    newWords: member("newWords") === true,
    handoff: handoffBytes,
    card: cardBytes,
    vault: bytes.slice(8 + length),
  };
}

/** The new key kept under `tag`, or undefined only when none is. One the key store can't give, or that doesn't read, throws. */
function readNext(keys: PlatformKeys, tag: string): Next | undefined {
  const bytes = keys.load(nextVaultName(tag));
  return bytes === undefined ? undefined : decodeNext(bytes);
}

/** Whether the slot's cache says `head` was seen stored. A cache that is gone, unreadable, stale or another device's says nothing. */
async function seenStored(store: DeviceStore, slot: string, head: Uint8Array): Promise<boolean> {
  try {
    const value: unknown = JSON.parse((await store.get(recordKey(slot))) ?? "null");
    const member = (name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);
    return member("stage") === "stored" && member("head") === encodeBase64url(head);
  } catch {
    return false;
  }
}

/**
 * What a rotation kept under `tag` puts at stake if its new key goes, read from the key's own description without opening anything: whether
 * its head was seen stored (one not yet seen may still have been stored, its answer lost), whether it made new recovery words (shown only once
 * the rotation is seen through, so never yet), and whether it wrote a wrap that recovery words open (rule 340, steps 5 and 7).
 */
export interface KeptStake {
  readonly stored: boolean;
  readonly newWords: boolean;
  readonly wrap: boolean;
}

/** `KeptStake` for the rotation kept under `tag`; "unread" for a new key, or a key store, that won't read now; undefined where none is kept. */
export async function keptStake(store: DeviceStore, slot: string, keys: PlatformKeys, tag: string): Promise<KeptStake | "unread" | undefined> {
  let next: Next | undefined;
  try {
    next = readNext(keys, tag);
  } catch {
    return "unread";
  }
  if (next === undefined) {
    return undefined;
  }
  return { stored: await seenStored(store, slot, next.head), newWords: next.newWords, wrap: next.wrap !== undefined };
}

/**
 * The rotation this device keeps: read from the new key's own description, with the cache saying only whether its head was seen stored.
 * `foreign` for a new key that names another account or key set, which this device never posts, finishes or drops. Undefined when no new
 * key is kept, which is the only "nothing pending" there is.
 */
export async function readKept(at: KeptAt): Promise<PendingRotation | "foreign" | undefined> {
  const next = readNext(at.keys, at.owner.tag);
  if (next === undefined) {
    return undefined;
  }
  if (next.owner.account !== at.owner.account || next.owner.tag !== at.owner.tag) {
    return "foreign";
  }
  const stage = (await seenStored(at.store, at.slot, next.head)) ? "stored" : "made";
  return {
    head: next.head,
    wrap: next.wrap,
    stage,
    ...(next.newWords ? { newWords: true as const } : {}),
    ...(next.handoff === undefined ? {} : { handoff: next.handoff }),
    ...(next.card === undefined ? {} : { card: next.card }),
  };
}

/** Whether a new key is kept under `tag`, readable or not: what stops an erase of a device that can't be opened to ask. */
export function keepsNext(keys: PlatformKeys, tag: string): boolean {
  return keys.load(nextVaultName(tag)) !== undefined;
}

/**
 * Keeps a rotation just made: the sealed new key with its description, beside the vault, before anything is sent. Refuses to write over
 * a new key already there: that one is taken up first.
 */
export function keepMade(
  at: KeptAt,
  made: {
    readonly head: Uint8Array;
    readonly wrap: Uint8Array | undefined;
    readonly newWords: boolean;
    readonly handoff?: Uint8Array | undefined;
    readonly card?: Uint8Array | undefined;
  },
  vault: Uint8Array,
): void {
  if (keepsNext(at.keys, at.owner.tag)) {
    throw new RotationKept("a new root key is kept here already");
  }
  const { handoff, card } = made;
  at.keys.store(nextVaultName(at.owner.tag), encodeNext({ owner: at.owner, head: made.head, wrap: made.wrap, newWords: made.newWords, handoff, card, vault }));
}

/** Caches that the kept rotation's head was seen stored: the next open takes the new key as the device's own. */
export async function markStored(at: KeptAt, head: Uint8Array): Promise<void> {
  await at.store.set(recordKey(at.slot), JSON.stringify({ head: encodeBase64url(head), stage: "stored" }));
}

/** Carries the cache with a device that moves to another slot: a copy, written before the device is; the one left behind says nothing to anyone. */
export async function copyRecord(store: DeviceStore, from: string, to: string): Promise<void> {
  const text = await store.get(recordKey(from)).catch(() => undefined);
  if (text !== undefined) {
    await store.set(recordKey(to), text);
  }
}

/** Whether the slot holds a cache at all: only a device with one has anything to settle at its open. */
export async function hasRecord(store: DeviceStore, slot: string): Promise<boolean> {
  return (await store.get(recordKey(slot))) !== undefined;
}

type Reason =
  /** The new key was copied over the vault: `copied` is what was written, checked here against what the vault reads back. */
  | { readonly why: "completed"; readonly copied: Uint8Array }
  /** This device's verified chain, `heads`, holds another head at `seq`, the rotation head's place: it can never land. */
  | { readonly why: "superseded"; readonly heads: readonly Uint8Array[]; readonly seq: number; readonly head: Uint8Array }
  /** The account is deleted: there is nothing left for the new key to be the only copy of. */
  | { readonly why: "account_deleted" }
  /**
   * The person left the server this phone kept the account for anyway, after an ordinary leave stopped on this key and they confirmed on
   * this phone that its keys for that server go, this one included (session/owner.ts `leaveServerAnyway`). Nothing here can check it.
   */
  | { readonly why: "left_server" };

/**
 * The one place a new root key or a rotation's cache is deleted, and only for a reason it has checked itself. Anything else throws, with
 * nothing deleted.
 */
async function dropRotation(
  target: { readonly store: DeviceStore; readonly slot: string; readonly keys: PlatformKeys; readonly tag: string },
  reason: Reason,
): Promise<void> {
  if (reason.why === "completed") {
    const vault = target.keys.load(vaultName(target.tag));
    if (vault === undefined || !same(vault, reason.copied)) {
      throw new RotationKept("the vault doesn't hold the new root key");
    }
  }
  if (reason.why === "superseded") {
    const there = reason.heads[reason.seq];
    if (there === undefined || same(there, reason.head)) {
      throw new RotationKept("the chain holds no other head at the rotation head's place");
    }
  }
  target.keys.erase(nextVaultName(target.tag));
  await target.store.delete(recordKey(target.slot));
}

/**
 * A kept rotation whose head was seen stored, seen through (rule 340, step 7): the new key is written over the vault and read back, which
 * is the old root key wiped; `keep` pins the head after the heads kept; and only then do the new key's own item and the cache go. A stop
 * anywhere is taken up again at the next open. Answers the heads the device keeps afterwards; `heads` as they were when nothing is kept,
 * it is another device's, or its head isn't known stored.
 */
export async function settleStored(
  at: KeptAt,
  heads: readonly Uint8Array[],
  keep: (heads: readonly Uint8Array[]) => Promise<void>,
): Promise<readonly Uint8Array[]> {
  const next = readNext(at.keys, at.owner.tag);
  if (next === undefined || next.owner.account !== at.owner.account || next.owner.tag !== at.owner.tag) {
    return heads;
  }
  // The one gate: the note, which is written only by a device whose own verified chain held the head. There is no way round it.
  if (!(await seenStored(at.store, at.slot, next.head))) {
    return heads;
  }
  // A copy left by a stop while the old vault was sealed again holds the old root key, and could later take the new one's place: it goes first.
  // Neither platform says when an erase failed, so it is looked for again.
  at.keys.erase(againName(at.owner.tag));
  if (at.keys.load(againName(at.owner.tag)) !== undefined) {
    throw new Error("the copy of the old root key is still there");
  }
  at.keys.store(vaultName(at.owner.tag), next.vault);
  const pinned = heads.some((head) => same(head, next.head)) ? heads : [...heads, next.head];
  await keep(pinned);
  await dropRotation({ ...at, tag: at.owner.tag }, { why: "completed", copied: next.vault });
  return pinned;
}

/**
 * Drops this device's kept rotation once its own verified chain, `heads`, holds another head at the rotation head's place (`seq`). False,
 * with nothing dropped, when none is kept, it is another device's, or the chain doesn't say so: a refusal, an error or a lost answer
 * never ends a rotation.
 */
export async function dropSuperseded(at: KeptAt, heads: readonly Uint8Array[], seqOf: (head: Uint8Array) => number | undefined): Promise<boolean> {
  const next = readNext(at.keys, at.owner.tag);
  if (next === undefined || next.owner.account !== at.owner.account || next.owner.tag !== at.owner.tag) {
    return false;
  }
  const seq = seqOf(next.head);
  const there = seq === undefined ? undefined : heads[seq];
  if (seq === undefined || there === undefined || same(there, next.head)) {
    return false;
  }
  await dropRotation({ ...at, tag: at.owner.tag }, { why: "superseded", heads, seq, head: next.head });
  return true;
}

/** The account is deleted: whatever its device kept of a rotation goes with it, read or unread. */
export async function dropForDeletedAccount(target: {
  readonly store: DeviceStore;
  readonly slot: string;
  readonly keys: PlatformKeys;
  readonly tag: string;
}): Promise<void> {
  await dropRotation(target, { why: "account_deleted" });
}

/** Drops whatever is kept of a rotation under `tag` when the person leaves its server anyway; app-device.ts alone calls it, for that alone. */
export async function dropForLeftServer(target: {
  readonly store: DeviceStore;
  readonly slot: string;
  readonly keys: PlatformKeys;
  readonly tag: string;
}): Promise<void> {
  await dropRotation(target, { why: "left_server" });
}
