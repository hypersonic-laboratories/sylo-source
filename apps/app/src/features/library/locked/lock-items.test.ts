// The locked items against the real crypto core: what a device seals it can read again, and nothing opens under another lock or key id.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { LockedItem } from "@sylo/protocol/client/drive-locked";
import { describe, expect, it } from "vitest";
import { childrenOf, innerContext, type LockKeys, newFolder, readEntries, resealed } from "./lock-items";

const module = await loadModule();
const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
const account = new Uint8Array(32).fill(7);
const first = crypto.lockMake();
if (!first.ok) throw new Error("no lock");
const made = { lock: first.lock, kid: first.kid, ls: first.ls, lp: first.lp };
const keys: LockKeys = { account, lock: made.lock, kid: made.kid, ls: made.ls };
const at = "2026-11-12T10:00:00.000Z";
const fid = (c: string) => `d${c.repeat(21)}`;
const file = (c: string) => `f${c.repeat(21)}`;

/** An item as the object holds it: written the way the object's `putIn` writes one (an item key, its wrap and the inner record sealed under it). */
function locked(id: string, inner: Record<string, unknown>): LockedItem {
  const ik = crypto.lockItemKey();
  if (!ik.ok) throw new Error("no key");
  const wrap = crypto.lockItemWrap({ lp: made.lp, account, lock: made.lock, kid: made.kid, item: id, ik: ik.ik });
  const sealed = crypto.lockSeal({
    ik: ik.ik,
    lock: made.lock,
    item: id,
    kid: made.kid,
    ctx: innerContext(id),
    plaintext: new TextEncoder().encode(JSON.stringify(inner)),
  });
  if (!(wrap.ok && sealed.ok)) throw new Error("no seal");
  return {
    id,
    lock: encodeBase64url(made.lock),
    kid: encodeBase64url(made.kid),
    wrap: encodeBase64url(wrap.wrap),
    sealed: encodeBase64url(sealed.sealed),
    size: 4096,
    version: 1,
    at,
  };
}

describe("reading Locked", () => {
  it("opens names and places that only the secret can open", () => {
    const items = [
      locked(fid("a"), { name: "Passport", at: 5 }),
      locked(file("b"), { name: "scan.pdf", media: "application/pdf", plainSize: 900, parent: fid("a"), at: 6, changed: 9 }),
    ];
    const { entries, unreadable } = readEntries(crypto, keys, items);
    expect(unreadable).toBe(0);
    expect(entries.map((e) => [e.name, e.kind, e.parent ?? null, e.size, e.at])).toEqual([
      ["Passport", "folder", null, 0, 5],
      ["scan.pdf", "file", fid("a"), 900, 9],
    ]);
    expect(childrenOf(entries, null).map((e) => e.name)).toEqual(["Passport"]);
    expect(childrenOf(entries, fid("a")).map((e) => e.name)).toEqual(["scan.pdf"]);
  });
  it("leaves out, and counts, an item of another lock or a damaged seal", () => {
    const other = crypto.lockMake();
    if (!other.ok) throw new Error("no lock");
    const good = locked(file("c"), { name: "ok.txt" });
    const wrongKeys: LockKeys = { ...keys, ls: other.ls };
    expect(readEntries(crypto, wrongKeys, [good])).toEqual({ entries: [], unreadable: 1 });
    expect(readEntries(crypto, keys, [{ ...good, sealed: `${good.sealed.slice(0, -4)}AAAA` }]).unreadable).toBe(1);
    expect(readEntries(crypto, keys, [{ ...good, id: file("d") }]).unreadable).toBe(1);
  });
});

describe("renaming and moving inside Locked", () => {
  it("rewrites the sealed record under the same item key, keeping what it did not change", () => {
    const item = locked(file("e"), { name: "old.txt", media: "text/plain", plainSize: 12, at: 1 });
    const next = resealed(crypto, keys, item, { name: "new.txt", parent: fid("f") }, 77);
    expect(next).toBeDefined();
    const { entries } = readEntries(crypto, keys, [{ ...item, sealed: next as string }]);
    expect(entries[0]).toMatchObject({ name: "new.txt", parent: fid("f"), media: "text/plain", size: 12, at: 77 });
    const top = resealed(crypto, keys, { ...item, sealed: next as string }, { parent: null }, 78);
    expect(readEntries(crypto, keys, [{ ...item, sealed: top as string }]).entries[0]?.parent).toBeUndefined();
  });
  it("refuses an item that does not open", () => {
    const item = locked(file("g"), { name: "a" });
    const other = crypto.lockMake();
    if (!other.ok) throw new Error("no lock");
    expect(resealed(crypto, { ...keys, ls: other.ls }, item, { name: "b" }, 1)).toBeUndefined();
  });
  it("makes a folder inside Locked that reads back", () => {
    const folder = newFolder(crypto, { ...keys, lp: made.lp }, fid("h"), { name: "Taxes", parent: fid("a") }, 5);
    expect(folder).toBeDefined();
    const item: LockedItem = { ...locked(fid("h"), {}), wrap: (folder as { wrap: string }).wrap, sealed: (folder as { sealed: string }).sealed };
    expect(readEntries(crypto, keys, [item]).entries[0]).toMatchObject({ name: "Taxes", kind: "folder", parent: fid("a") });
  });
});
