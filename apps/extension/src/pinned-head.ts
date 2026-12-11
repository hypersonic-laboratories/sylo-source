// The account's head the pairing pinned (crypto objects spec, rule 203): the pairing keeps it so what the extension checks later is checked
// against the head the person's phone gave it, never one the edge names. This reads it back and holds it to the grant it was given with: a head
// that is gone, that isn't one, or that is not the grant's `bundle` is a pairing that can't be trusted any more.
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { ACCOUNT_KEY, HEAD_KEY, type LinkStore } from "./link.ts";

export type Pin = { readonly ok: true; readonly head: Uint8Array; readonly id: Uint8Array } | { readonly ok: false; readonly code: string };

const same = (left: Uint8Array, right: unknown): boolean =>
  right instanceof Uint8Array && left.length === right.length && left.every((byte, at) => byte === right[at]);

/** The pinned head, once it has been checked against the account and the grant (base64url) the pairing kept with it. */
export async function readPinnedHead(store: LinkStore, crypto: SyloCrypto, grant: string): Promise<Pin> {
  const kept = await store.get([HEAD_KEY, ACCOUNT_KEY]);
  const head = typeof kept[HEAD_KEY] === "string" ? decodeBase64url(kept[HEAD_KEY]) : undefined;
  const account = typeof kept[ACCOUNT_KEY] === "string" ? decodeBase64url(kept[ACCOUNT_KEY]) : undefined;
  const bytes = decodeBase64url(grant);
  if (head === undefined || account === undefined || bytes === undefined) {
    return { ok: false, code: "no_pin" };
  }
  const decoded = crypto.decodeObject("bundle", head);
  const intent = crypto.decodeObject("intent", bytes);
  if (!decoded.ok || !intent.ok) {
    return { ok: false, code: "bad_pin" };
  }
  // A head names no account of its own: the grant's is the account the pairing kept, and the grant's `bundle` is this head's id.
  if (!same(account, intent.object.account)) {
    return { ok: false, code: "wrong_account" };
  }
  return same(decoded.id, intent.object.bundle) ? { ok: true, head, id: decoded.id } : { ok: false, code: "unknown_bundle_head" };
}
