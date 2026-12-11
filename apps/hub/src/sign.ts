// Signing a head (SIGNING.md): the next `seq` above what a reader holding the floor would take, checked by the core before it is returned. The signer host and the
// offline `sign` command both come through `signNext`; nothing here reads or writes a key.

import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { SyloCrypto } from "@sylo/crypto";
import { type Checked, checkHead, DAY_MS, MAX_LIFE_MS, signHead } from "./head.ts";
import { type CoreKey, type Environment, hex, type SigningKey, unhex } from "./keys.ts";

/** The head the seed holds, as the floor the next one is signed above: its generation and `seq`, with its bytes. */
export interface Floor {
  readonly generation: number;
  readonly seq: number;
  readonly held: Uint8Array;
}

/** The highest `seq` a key has signed, kept beside the key so a head is never signed twice at a number a reader has already taken. */
export function signedSeq(file: string): number {
  return existsSync(file) ? Number((JSON.parse(readFileSync(file, "utf8")) as { seq: number }).seq) : 0;
}

/** Records `seq` beside the key in one step (mode 600), so a head that was signed is never signed again at it, whatever stops the rest. */
export function recordSeq(file: string, seq: number): void {
  writeFileSync(`${file}.new`, `${JSON.stringify({ seq })}\n`, { mode: 0o600 });
  chmodSync(`${file}.new`, 0o600);
  renameSync(`${file}.new`, file);
}

export interface SignInput {
  readonly env: Environment;
  readonly crypto: SyloCrypto;
  readonly key: SigningKey;
  /** The keys the build pins for the environment. */
  readonly keys: readonly CoreKey[];
  readonly indexHash: string;
  /** The seed's head, when there is one a reader of this build holds as its floor. */
  readonly seeded: Floor | undefined;
  /** The highest `seq` this key has signed, from the record beside it. */
  readonly recorded: number;
  readonly seq?: number | undefined;
  readonly days: number;
  readonly now: number;
}

/** The head for `indexHash` at the next `seq`, checked by the core as a reader holding the seed's head would check it. Writes nothing. */
export function signNext(input: SignInput): { head: Uint8Array; checked: Checked; seq: number } {
  const { env, crypto, key, keys, seeded } = input;
  if (!keys.some((each) => hex(each.kid) === hex(key.kid))) {
    throw new Error(`that key's id is not one apps/hub/keys/${env}.json pins`);
  }
  if (seeded !== undefined && seeded.generation > key.generation) {
    throw new Error(`the seed's head was signed by a key of generation ${seeded.generation}, newer than this key's: a reader would refuse an older key's head`);
  }
  const floor = Math.max(input.recorded, seeded !== undefined && seeded.generation === key.generation ? seeded.seq : 0);
  const seq = input.seq ?? floor + 1;
  if (seq <= floor) {
    throw new Error(`seq ${seq} is not after ${floor}, the highest this key has signed or the seed holds: a reader that took that head would refuse this one`);
  }
  const expires = input.now + Math.min(input.days * DAY_MS, MAX_LIFE_MS);
  const head = signHead({ key, env, seq, issued: input.now, expires, index: unhex(input.indexHash, 32, "the index's hash") });
  const checked = checkHead(crypto, { head, keys, env, now: input.now, ...(seeded === undefined ? {} : { accepted: seeded }) });
  if (typeof checked === "string") {
    throw new Error(`the core refuses the head just made: ${checked}`);
  }
  return { head, checked, seq };
}
