// The key-release Worker's public keys as every build carries them (docs/specs/key-release/v1.md, rules 4 to 6): devices seal deposits to the
// newest generation's recipient, and whoever checks a receipt takes the generation its `by` names. Staging's and production's sets are compiled
// in here, the same text for every component; local's is the build's own configuration, as each developer's Worker has its own master
// secret. Never from the backend, a request, a frame or storage: a key set changes only with a build.
import { type KeySet, keySetEnvironments, keySetSchema } from "./binding.ts";

export type KeySetEnvironment = (typeof keySetEnvironments)[number];
export type KeySetGeneration = KeySet["generations"][number];

/**
 * Staging's and production's key sets, in rule 4's text form, as the master secret's tool printed them, unchanged. An environment whose master
 * secret isn't made yet is `null` here: it has no key-release Worker to seal to or take receipts from, and nothing here pretends otherwise.
 */
export const BUILT_IN_KEY_SETS: Readonly<Record<Exclude<KeySetEnvironment, "local">, string | null>> = {
  staging:
    // biome-ignore lint/security/noSecrets: staging's public key set, the Worker's signing key and recipient; no secret.
    '{"env":"staging","generations":[{"generation":1,"sign":"HZUSAk9OiMGxKL48QC1lok2OBQFOugo7oukuNSILxmk","recipient":"XzRll-BugvJFW4yUqnZQdCbRclMpUKd_90pOoPpk0zU","kem":32}]}',
  production:
    // biome-ignore lint/security/noSecrets: production's public key set, the Worker's signing key, recipient and lock key; no secret.
    '{"env":"production","generations":[{"generation":1,"sign":"w1ZonN2V0BySF4gAxW4rHP4_7etKst3olXRjWs2i4c4","recipient":"HVKfMagDuKEZN5vpCgaLESZscBN0NnVa8o0xHxsxnxI","kem":32,"lock":"TuW5tNV6K7w8CpjtQgBls3o1bLXQ2bs8YtnEunOPCEU"}]}',
};

/** A key set a build can't start with (rule 4): it breaks the rule, or names another environment than the build's. */
export class KeySetError extends Error {
  override readonly name = "KeySetError";
}

/** A key set read for a build: the set, or none where there is none yet; or why the build can't start with it. */
export type KeySetRead = { readonly ok: true; readonly set: KeySet | undefined } | { readonly ok: false; readonly reason: string };

/** Rule 4's text form, checked for `env`: a set that breaks the rule or names another environment is refused, and the build doesn't start. */
export function readKeySetText(text: string, env: KeySetEnvironment): KeySetRead {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "the key set isn't JSON" };
  }
  const parsed = keySetSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, reason: "the key set breaks rule 4" };
  }
  return parsed.data.env === env ? { ok: true, set: parsed.data } : { ok: false, reason: `the key set is ${parsed.data.env}'s, not ${env}'s` };
}

/**
 * The key set a build for `env` carries: staging's and production's from this module, local's from `local`, the build's own configuration
 * (a variable holding rule 4's text). None where there is none yet. A local value given to another environment's build is refused, as is
 * a set that breaks rule 4: every build takes its set from one place, and a broken one stops it.
 */
export function readKeySet(env: string, local?: string): KeySetRead {
  if (!isKeySetEnvironment(env)) {
    return { ok: false, reason: `no key set is made for ${env}` };
  }
  if (env !== "local") {
    if (local !== undefined) {
      return { ok: false, reason: "only a local build takes its key set from its configuration" };
    }
    const text = BUILT_IN_KEY_SETS[env];
    return text === null ? { ok: true, set: undefined } : readKeySetText(text, env);
  }
  return local === undefined || local === "" ? { ok: true, set: undefined } : readKeySetText(local, env);
}

/** `readKeySetText`, throwing `KeySetError` for a set the build can't start with. */
export function parseKeySet(text: string, env: KeySetEnvironment): KeySet {
  const read = readKeySetText(text, env);
  if (!read.ok || read.set === undefined) {
    throw new KeySetError(read.ok ? "no key set" : read.reason);
  }
  return read.set;
}

/** `readKeySet`, throwing `KeySetError` for a set the build can't start with. */
export function keySetFor(env: string, local?: string): KeySet | undefined {
  const read = readKeySet(env, local);
  if (!read.ok) {
    throw new KeySetError(read.reason);
  }
  return read.set;
}

function isKeySetEnvironment(env: string): env is KeySetEnvironment {
  return (keySetEnvironments as readonly string[]).includes(env);
}

/**
 * The key a receipt is checked with (rule 5): the signing key of the generation whose key id is the receipt's `by`, or the newest when none
 * is, which then fails the check `unknown_key`. `signKid` is the crypto core's key id of an Ed25519 public key.
 */
export function receiptKey(set: KeySet, by: Uint8Array, signKid: (sign: Uint8Array) => Uint8Array): Uint8Array {
  const named = set.generations.find((generation) => sameBytes(signKid(generation.sign), by));
  return (named ?? newest(set)).sign;
}

/** The generation a device seals each deposit to: the newest the set lists (rule 5). */
export function newest(set: KeySet): KeySetGeneration {
  const last = set.generations.at(-1);
  if (last === undefined) {
    throw new KeySetError("a key set lists a generation");
  }
  return last;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
