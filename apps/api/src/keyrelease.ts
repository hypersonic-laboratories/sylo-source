// The key-release Worker's signing key, which receipts are checked with: from the key set the backend's own build carries, never from a
// request or its database (backend API spec, rule 84; key release spec, rule 5). Requests under a routine, task or renewal intent carry one.
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import { newest, receiptKey } from "@sylo/protocol/keyrelease/key-set";
import type { Core } from "./core.ts";

/** 32 zero bytes: the encoding of a point of small order, which the core never takes as a key (crypto objects spec, rule 14). */
const NO_KEY = new Uint8Array(32);

/**
 * The key `receipt` is checked with: the generation its `by` names, else the newest, which the check then refuses `unknown_key`. With no
 * key set, a key the core refuses, so every receipt fails `invalid_key`: there is no Worker whose releases could be read under.
 */
export function receiptKeyFor(core: Pick<Core, "receiptBy" | "keyId">, set: KeySet | undefined, receipt: Uint8Array): Uint8Array {
  if (set === undefined) {
    return NO_KEY;
  }
  const by = core.receiptBy(receipt);
  return by === null ? newest(set).sign : receiptKey(set, by, (sign) => core.keyId("ed25519", sign));
}
