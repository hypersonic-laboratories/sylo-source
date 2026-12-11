// Making a signed head (the hub spec, rule 4): a `hub-head` object, signed as the crypto objects spec's rules 46 to 48 say. The reader that
// checks one is the crypto core (`verify_head`); each head made here is checked by it before it is written anywhere.

import type { SyloCrypto } from "@sylo/crypto";
import { decode, encode } from "./cbor.ts";
import type { CoreKey, Environment, SigningKey } from "./keys.ts";

export const DAY_MS = 86_400_000;
/** A head lives at most this long (the hub spec, rule 4). */
export const MAX_LIFE_MS = 30 * DAY_MS;

export interface HeadInput {
  readonly key: SigningKey;
  readonly env: Environment;
  readonly seq: number;
  readonly issued: number;
  readonly expires: number;
  /** The SHA-256 of the index file the head names. */
  readonly index: Uint8Array;
}

/** The signed head's bytes. */
export function signHead(input: HeadInput): Uint8Array {
  const body = encode({
    v: 1,
    type: "hub-head",
    env: input.env,
    seq: input.seq,
    issued: input.issued,
    expires: input.expires,
    index: input.index,
    by: input.key.kid,
  });
  return encode({ body, sig: input.key.signature(encode(["sylo/v1/signed", body])) });
}

export interface Checked {
  readonly generation: number;
  readonly seq: number;
  readonly index: Uint8Array;
  readonly issued: number;
  readonly expires: number;
}

/** A head through the core's `verify_head`, as a build's reader would take it with nothing accepted before. With `expiryAside` a head that has
 * run out passes, read at the moment it was issued: a build's seed may have (the hub spec, rule 19). The refusal's code is the string. */
export function checkHead(
  crypto: SyloCrypto,
  input: {
    head: Uint8Array;
    keys: readonly CoreKey[];
    env: Environment;
    now: number;
    expiryAside?: boolean;
    /** The head a reader accepted before, with its bytes: what this head must not roll back (the hub spec, rule 6). None, as for a first reader. */
    accepted?: { generation: number; seq: number; held: Uint8Array };
  },
): Checked | string {
  const floor = input.accepted === undefined ? { accepted: { generation: 0, seq: 0 } } : { accepted: input.accepted, held: input.accepted.held };
  const ask = (now: number) => crypto.verifyHead({ head: input.head, keys: input.keys, env: input.env, ...floor, now });
  const verdict = ask(input.now);
  if (verdict.ok) {
    return verdict;
  }
  if (verdict.code !== "expired" || input.expiryAside !== true) {
    return verdict.code;
  }
  // Every rule before the clock's last was met, so the body is well formed: read when it was issued.
  const outer = decode(input.head) as { readonly body: Uint8Array };
  const issued = (decode(outer.body) as { readonly issued: number }).issued;
  const again = ask(issued);
  return again.ok ? again : again.code;
}
