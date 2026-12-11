// Hub keys (the hub spec, rule 5): the public keys a build pins, and the private key's file on the one machine that holds it.
//
// A private key is a file of its holder's: mode 0600, made by `keygen`, never in this repository, a container, CI or a Worker. Nothing here ever
// prints it. The key id is the crypto objects spec's (rule 12, with the algorithm "ed25519"): the SHA-256 of ["sylo/v1/key-id", "ed25519", key].

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { encode } from "./cbor.ts";

export type Environment = "production" | "staging";

/** A key a build pins: its generation (the hub spec, rule 5) and its public half. */
export interface PinnedKey {
  readonly generation: number;
  readonly publicKey: string;
}

/** A pinned key as the core's `verify_head` takes it. */
export interface CoreKey {
  readonly kid: Uint8Array;
  readonly pk: Uint8Array;
  readonly generation: number;
}

export function keyId(publicKey: Uint8Array): Uint8Array {
  return createHash("sha256")
    .update(encode(["sylo/v1/key-id", "ed25519", publicKey]))
    .digest();
}

export function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

export function unhex(text: string, length: number, what: string): Uint8Array {
  if (!/^[0-9a-f]+$/.test(text) || text.length !== length * 2) {
    throw new Error(`${what} is not ${length} bytes in lowercase hex`);
  }
  return new Uint8Array(Buffer.from(text, "hex"));
}

/** What `keys/<env>.json` holds for the core: at most two keys, each with its generation (the hub spec, rule 5). */
export function pinnedKeys(file: string): CoreKey[] {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { keys?: PinnedKey[] };
  const keys = parsed.keys ?? [];
  if (keys.length === 0 || keys.length > 2) {
    throw new Error(`${file} pins ${keys.length} keys, and a build pins one or two`);
  }
  return keys.map((key) => {
    const pk = unhex(key.publicKey, 32, `a public key in ${file}`);
    return { kid: keyId(pk), pk, generation: key.generation };
  });
}

// An Ed25519 private key in PKCS #8 is this prefix and the 32-byte seed.
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");

/** A private key held in a file, for signing. */
export interface SigningKey {
  readonly generation: number;
  readonly env: Environment;
  readonly publicKey: Uint8Array;
  readonly kid: Uint8Array;
  signature(data: Uint8Array): Uint8Array;
}

function holding(env: Environment, generation: number, privateKey: KeyObject): SigningKey {
  const der = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const publicKey = new Uint8Array(der.subarray(der.length - 32));
  return { generation, env, publicKey, kid: keyId(publicKey), signature: (data) => new Uint8Array(sign(null, data, privateKey)) };
}

/** Makes a key and writes it to `file`, which must not exist, with no access for anyone but its holder. Returns the public half to pin. */
export function generateKey(file: string, env: Environment, generation: number): SigningKey {
  const { privateKey } = generateKeyPairSync("ed25519");
  const seed = new Uint8Array(privateKey.export({ type: "pkcs8", format: "der" }).subarray(16));
  writeFileSync(file, `${JSON.stringify({ env, generation, seed: hex(seed) })}\n`, { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  return holding(env, generation, privateKey);
}

/** Reads a key file, refusing one anyone but its holder can read. */
export function readKey(file: string, env: Environment, generation?: number): SigningKey {
  if ((statSync(file).mode & 0o077) !== 0) {
    throw new Error(`${file} can be read by others: chmod 600 it, and think about who else may have read it`);
  }
  const parsed = parseKeyFile(file);
  if (parsed.env !== env || typeof parsed.generation !== "number" || typeof parsed.seed !== "string") {
    throw new Error(`${file} is not a ${env} Hub key`);
  }
  if (generation !== undefined && parsed.generation !== generation) {
    throw new Error(`${file} is not generation ${generation}`);
  }
  const seed = unhex(parsed.seed, 32, "the key's seed");
  return holding(env, parsed.generation, createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" }));
}

/** A key file's members; a file that isn't JSON is refused without a word of it, as it may be a key. */
function parseKeyFile(file: string): { env?: string; generation?: number; seed?: string } {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as { env?: string; generation?: number; seed?: string };
  } catch {
    // biome-ignore lint/style/useErrorCause: the parser's own message quotes the text it stopped at, which here may be the seed
    throw new Error(`${file} is not a Hub key file`);
  }
}

/** The generation and public half of the key a key file's text holds, derived in memory; nothing of the seed leaves this function, and a text that is not a Hub key of
 * `env` gives nothing (no message, as the text may be a key). */
export function publicKeyOfText(text: string, env: Environment): { generation: number; publicKey: Uint8Array } | undefined {
  try {
    const parsed = JSON.parse(text) as { env?: unknown; generation?: unknown; seed?: unknown };
    if (parsed.env !== env || typeof parsed.generation !== "number" || typeof parsed.seed !== "string") {
      return undefined;
    }
    const seed = unhex(parsed.seed, 32, "the key's seed");
    const held = holding(env, parsed.generation, createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" }));
    return { generation: parsed.generation, publicKey: held.publicKey };
  } catch {
    return undefined;
  }
}

/** A key made from a label alone, for tests: never a key anyone holds, and never pinned by a build. */
export function testKey(label: string, env: Environment, generation: number): SigningKey {
  const seed = createHash("sha256").update(`hub test key ${label}`).digest();
  return holding(env, generation, createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" }));
}
