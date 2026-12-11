/**
 * Locked items on the device (spec 2.3.2 and 2.3.3, steps 3 and 5): opens each locked record's seal with the lock's secret, and seals a rename, a move inside
 * Locked or a new folder inside it. Every keyed step is the crypto core's (`lock*`); this file moves bytes and JSON. The secret and every item key are zeroed
 * before a function returns, and nothing here is kept: the caller holds the entries in memory until Locked closes.
 */
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { LockedItem } from "@sylo/protocol/client/drive-locked";
import type { LockedEntry } from "./lock-session";

/** The core's operations this file uses: a test gives the real core, a phone the one it holds. */
export type LockCrypto = Pick<SyloCrypto, "lockItemKey" | "lockItemWrap" | "lockItemUnwrap" | "lockSeal" | "lockOpen">;

/** The lock a device holds the secret of: its ids and the account it belongs to (the wrap and the seal both bind them). */
export type LockKeys = { readonly account: Uint8Array; readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * The context a locked item's inner record is sealed under. It names no record version, so a rename needs none: the item's id, the lock and the key id bind it
 * (the object's `lockedInnerContext`, which this must match).
 */
export const innerContext = (id: string) => ({ use: "record", scope: "files", kind: id.startsWith("d") ? "folder" : "file", id, version: 1 }) as const;

/** What the sealed record holds that a screen needs: the rest (pieces, details) is the file record's and rides along unread. */
type Inner = { name?: unknown; parent?: unknown; plainSize?: unknown; media?: unknown; at?: unknown; changed?: unknown } & Record<string, unknown>;

function parse(bytes: Uint8Array): Inner | undefined {
  try {
    const value: unknown = JSON.parse(decoder.decode(bytes));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Inner) : undefined;
  } catch {
    return undefined;
  }
}

function entryOf(item: LockedItem, inner: Inner): LockedEntry | undefined {
  if (typeof inner.name !== "string" || inner.name === "") return undefined;
  const folder = item.id.startsWith("d");
  const size = typeof inner.plainSize === "number" ? inner.plainSize : 0;
  return {
    id: item.id,
    kind: folder ? "folder" : "file",
    name: inner.name,
    ...(typeof inner.parent === "string" ? { parent: inner.parent } : {}),
    size: folder ? 0 : size,
    ...(typeof inner.media === "string" ? { media: inner.media } : {}),
    at: typeof inner.changed === "number" ? inner.changed : typeof inner.at === "number" ? inner.at : 0,
    ...(item.trashed === undefined ? {} : { trashed: item.trashed }),
  };
}

/** Opens every locked item the secret opens. An item that does not open (another key id, a damaged seal) is left out and counted, never shown half. */
export function readEntries(crypto: LockCrypto, keys: LockKeys, items: readonly LockedItem[]): { entries: LockedEntry[]; unreadable: number } {
  const entries: LockedEntry[] = [];
  let unreadable = 0;
  for (const item of items) {
    const wrap = decodeBase64url(item.wrap);
    const sealed = decodeBase64url(item.sealed);
    const unwrapped =
      wrap && sealed ? crypto.lockItemUnwrap({ ls: keys.ls, account: keys.account, lock: keys.lock, kid: keys.kid, item: item.id, wrap }) : undefined;
    if (!(wrap && sealed && unwrapped?.ok)) {
      unreadable += 1;
      continue;
    }
    const ik = unwrapped.ik;
    try {
      const opened = crypto.lockOpen({ ik, lock: keys.lock, item: item.id, kid: keys.kid, ctx: innerContext(item.id), sealed });
      const entry = opened.ok ? entryOf(item, parse(opened.plaintext) ?? {}) : undefined;
      if (entry) entries.push(entry);
      else unreadable += 1;
    } finally {
      ik.fill(0);
    }
  }
  return { entries, unreadable };
}

/** A rename or a move inside Locked (`locked_update`): the item's own sealed record rewritten under its own key, `changed` set. Undefined when it does not open. */
export function resealed(
  crypto: LockCrypto,
  keys: LockKeys,
  item: LockedItem,
  change: { name?: string; parent?: string | null },
  at: number,
): string | undefined {
  const wrap = decodeBase64url(item.wrap);
  const sealed = decodeBase64url(item.sealed);
  if (!(wrap && sealed)) return undefined;
  const unwrapped = crypto.lockItemUnwrap({ ls: keys.ls, account: keys.account, lock: keys.lock, kid: keys.kid, item: item.id, wrap });
  if (!unwrapped.ok) return undefined;
  const ik = unwrapped.ik;
  try {
    const ctx = innerContext(item.id);
    const opened = crypto.lockOpen({ ik, lock: keys.lock, item: item.id, kid: keys.kid, ctx, sealed });
    const inner = opened.ok ? parse(opened.plaintext) : undefined;
    if (!inner) return undefined;
    const { parent: _old, ...rest } = inner;
    const next: Inner = {
      ...rest,
      ...(change.name === undefined ? {} : { name: change.name }),
      ...(change.parent === undefined ? (typeof _old === "string" ? { parent: _old } : {}) : change.parent === null ? {} : { parent: change.parent }),
      changed: at,
    };
    const made = crypto.lockSeal({ ik, lock: keys.lock, item: item.id, kid: keys.kid, ctx, plaintext: encoder.encode(JSON.stringify(next)) });
    return made.ok ? encodeBase64url(made.sealed) : undefined;
  } finally {
    ik.fill(0);
  }
}

/** A new folder inside Locked (`locked_make`): its item key wrapped to the lock's public key and its name and place sealed under it. */
export function newFolder(
  crypto: LockCrypto,
  keys: { readonly account: Uint8Array; readonly lock: Uint8Array; readonly kid: Uint8Array; readonly lp: Uint8Array },
  id: string,
  inner: { name: string; parent?: string },
  at: number,
): { wrap: string; sealed: string } | undefined {
  const made = crypto.lockItemKey();
  if (!made.ok) return undefined;
  const ik = made.ik;
  try {
    const wrapped = crypto.lockItemWrap({ lp: keys.lp, account: keys.account, lock: keys.lock, kid: keys.kid, item: id, ik });
    const body = { name: inner.name, ...(inner.parent === undefined ? {} : { parent: inner.parent }), at, changed: at };
    const sealed = crypto.lockSeal({ ik, lock: keys.lock, item: id, kid: keys.kid, ctx: innerContext(id), plaintext: encoder.encode(JSON.stringify(body)) });
    return wrapped.ok && sealed.ok ? { wrap: encodeBase64url(wrapped.wrap), sealed: encodeBase64url(sealed.sealed) } : undefined;
  } finally {
    ik.fill(0);
  }
}

/** The entries inside a folder of Locked (`null`: the top), folders first, then by name. */
export function childrenOf(entries: readonly LockedEntry[], parent: string | null): LockedEntry[] {
  return entries
    .filter((entry) => (entry.parent ?? null) === parent)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
}
