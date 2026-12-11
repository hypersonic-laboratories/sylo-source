// Signing a key page release (SIGNING.md): the release key's file on the one offline machine that holds it, the manifest made from a build's
// `release.json` with every file hashed again, and the check a deploy runs with no key at all.
//
// A private key is a file of its holder's: mode 0600, made by `keygen`, never in this repository, a container, CI or a Worker. Nothing here
// ever prints it. Tests use keys made from a label (`testKey`), which no build pins.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Deployment,
  MAX_SEQ_JUMP,
  type Manifest,
  manifestBytes,
  type PinnedKey,
  readManifest,
  readSignature,
  signedMessage,
  verifyRelease,
} from "./manifest.ts";

/** A private key held in a file, for signing. */
export interface SigningKey {
  readonly environment: string;
  readonly generation: number;
  readonly publicKey: string;
  signature(data: Uint8Array): string;
}

// An Ed25519 private key in PKCS #8 is this prefix and the 32-byte seed.
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex");

function holding(environment: string, generation: number, privateKey: KeyObject): SigningKey {
  const der = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const publicKey = Buffer.from(der.subarray(der.length - 32)).toString("hex");
  return { environment, generation, publicKey, signature: (data) => sign(null, data, privateKey).toString("hex") };
}

/** Refuses to run where a release key must never be: CI. */
export function refuseInCi(what: string, env: NodeJS.ProcessEnv): void {
  if (env.CI !== undefined || env.GITHUB_ACTIONS !== undefined) {
    throw new Error(`${what} never runs in CI: the release key is held offline by the code owner (apps/keys/SIGNING.md)`);
  }
}

/** Makes a key and writes it to `file`, which must not exist, readable by its holder alone. Returns the public half to pin. */
export function generateKey(file: string, environment: string, generation: number): SigningKey {
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error("a generation is a whole number from 1");
  }
  const { privateKey } = generateKeyPairSync("ed25519");
  const seed = Buffer.from(privateKey.export({ type: "pkcs8", format: "der" }).subarray(PKCS8.length)).toString("hex");
  writeFileSync(file, `${JSON.stringify({ environment, generation, seed })}\n`, { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  return holding(environment, generation, privateKey);
}

/** Reads a key file, refusing one anyone but its holder can read, or one of another environment. */
export function readKey(file: string, environment: string): SigningKey {
  if ((statSync(file).mode & 0o077) !== 0) {
    throw new Error(`${file} can be read by others: chmod 600 it, and think about who else may have read it`);
  }
  let parsed: { environment?: unknown; generation?: unknown; seed?: unknown };
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as typeof parsed;
  } catch {
    // biome-ignore lint/style/useErrorCause: the parser's own message quotes the text it stopped at, which here may be the seed.
    throw new Error(`${file} is not a key page release key`);
  }
  const { generation, seed } = parsed;
  if (
    parsed.environment !== environment ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    typeof seed !== "string" ||
    !/^[0-9a-f]{64}$/.test(seed)
  ) {
    throw new Error(`${file} is not a ${environment} key page release key`);
  }
  return holding(environment, generation, createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" }));
}

/** A key made from a label alone, for tests: never a key anyone holds, and never pinned by a staging or production build. */
export function testKey(label: string, environment: string, generation: number): SigningKey {
  const seed = createHash("sha256").update(`key page release test key ${label}`).digest();
  return holding(environment, generation, createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" }));
}

/**
 * Production's pinned keys, from `keys/production.json` in `folder` and nowhere else: a pins file names no deployment by itself, so production's
 * says `"environment": "production"` beside its keys, and pins no key another environment's file in the folder pins. A copy of staging's file, or
 * staging's key under production's name, is refused: a production page would otherwise take releases signed for staging.
 */
export function productionPins(folder: string): PinnedKey[] {
  const file = join(folder, "production.json");
  if (!existsSync(file)) {
    throw new Error(`${file} doesn't exist: production's release key isn't pinned yet (SIGNING.md)`);
  }
  const named = (JSON.parse(readFileSync(file, "utf8")) as { environment?: unknown }).environment;
  if (named !== "production") {
    throw new Error(`${file} must say "environment": "production" beside its keys`);
  }
  const pinned = pinnedKeys(file);
  for (const other of readdirSync(folder).filter((name) => name.endsWith(".json") && name !== "production.json")) {
    const theirs = new Set(pinnedKeys(join(folder, other)).map((key) => key.publicKey));
    if (pinned.some((key) => theirs.has(key.publicKey))) {
      throw new Error(`${file} pins a key ${other} pins: production's release key is its own`);
    }
  }
  return pinned;
}

/** The keys `file` pins: one or two, each with its generation, as `keys/<env>.json` holds them. */
export function pinnedKeys(file: string): PinnedKey[] {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { keys?: unknown };
  const keys = Array.isArray(parsed.keys) ? parsed.keys : [];
  if (keys.length === 0 || keys.length > 2) {
    throw new Error(`${file} pins ${keys.length} keys, and a build pins one or two`);
  }
  const pinned = keys.map((key: unknown) => {
    const { generation, publicKey } = (key ?? {}) as { generation?: unknown; publicKey?: unknown };
    if (
      typeof generation !== "number" ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      typeof publicKey !== "string" ||
      !/^[0-9a-f]{64}$/.test(publicKey)
    ) {
      throw new Error(`${file}: each key is { "generation": n, "publicKey": "<64 hex digits>" }`);
    }
    return { generation, publicKey };
  });
  // A generation names one key: a verifier takes the first it finds, so a second entry for it would be dead weight at best.
  if (new Set(pinned.map((key) => key.generation)).size !== pinned.length) {
    throw new Error(`${file} pins two keys of one generation`);
  }
  return pinned;
}

/** Where a release path's file is in a build's folder. */
function fileOf(dist: string, path: string): string {
  return join(dist, path === "/" ? "index.html" : path.slice(1));
}

/** The build's `release.json`, every file hashed again from the folder: the manifest to sign at `seq`. */
export function manifestFor(dist: string, deployment: Deployment, seq: number): Manifest {
  const release = JSON.parse(readFileSync(join(dist, "release.json"), "utf8")) as Deployment & { files?: { path: string; sha256: string }[] };
  const manifest: Manifest = {
    v: 1,
    environment: release.environment,
    keyPage: release.keyPage,
    app: release.app,
    seq,
    files: (release.files ?? []).map(({ path, sha256 }) => ({ path, sha256 })),
  };
  // The same checks the service worker makes: a manifest it would refuse is never signed.
  if (readManifest(manifestBytes(manifest), deployment) === undefined) {
    throw new Error(
      `${dist}/release.json isn't a whole ${deployment.environment} release for ${deployment.keyPage}, or seq ${seq} isn't a whole number from 1`,
    );
  }
  for (const file of manifest.files) {
    const path = fileOf(dist, file.path);
    if (!existsSync(path) || createHash("sha256").update(readFileSync(path)).digest("hex") !== file.sha256) {
      throw new Error(`${path} isn't the file release.json names: build again rather than sign this folder`);
    }
  }
  return manifest;
}

/** The signer's own record of the last `seq` it signed for a deployment, on the offline machine: `{ environment, keyPage, app, seq }`. Never read
 * from the server, which is the party the signature exists to distrust. */
export interface Ledger {
  readonly file: string;
  /** The last `seq` signed, for a ledger that doesn't exist yet: a release was signed before the ledger was kept (SIGNING.md). */
  readonly start?: number;
}

/** The last `seq` signed for `deployment`, from its ledger; 0 for a deployment never signed. */
export function lastSigned(ledger: Ledger, deployment: Deployment): number {
  if (!existsSync(ledger.file)) {
    return ledger.start ?? 0;
  }
  if (ledger.start !== undefined) {
    throw new Error(`${ledger.file} already exists: the ledger is the record of the last seq, and --last only starts one`);
  }
  let parsed: { environment?: unknown; keyPage?: unknown; app?: unknown; seq?: unknown };
  try {
    parsed = JSON.parse(readFileSync(ledger.file, "utf8")) as typeof parsed;
  } catch {
    // biome-ignore lint/style/useErrorCause: the parser's own message quotes the text it stopped at, and the ledger is the signer's own file.
    throw new Error(`${ledger.file} is not a key page release ledger`);
  }
  const { seq } = parsed;
  if (
    parsed.environment !== deployment.environment ||
    parsed.keyPage !== deployment.keyPage ||
    parsed.app !== deployment.app ||
    typeof seq !== "number" ||
    !Number.isSafeInteger(seq) ||
    seq < 0
  ) {
    throw new Error(`${ledger.file} is not the ledger of ${deployment.environment} at ${deployment.keyPage}`);
  }
  return seq;
}

/** Throws unless every file of the release in `dist` is byte for byte the one in `other`: what the offline machine's own build must be to a
 * build someone else made (CI's artifact) before it signs for that one (SIGNING.md). */
export function assertSameBuild(dist: string, other: string): void {
  const files = [
    "release.json",
    ...manifestFor(dist, JSON.parse(readFileSync(join(dist, "release.json"), "utf8")) as Deployment, 1).files.map((file) => file.path),
  ];
  for (const name of files) {
    const path = name === "release.json" ? join(dist, name) : fileOf(dist, name);
    const counterpart = name === "release.json" ? join(other, name) : fileOf(other, name);
    if (!existsSync(counterpart) || !readFileSync(path).equals(readFileSync(counterpart))) {
      throw new Error(`${counterpart} isn't byte for byte ${path}: the build you were given isn't the build of this commit, so it is not signed`);
    }
  }
}

/** Signs the release in `dist` at `seq` with `key`, which `pinned` must pin, writing `manifest.json` and `manifest.sig` beside it.
 *
 * With a `ledger`, `seq` must be above the last one signed and no more than a leap above it, and is recorded once signed. With `sameAs`, the
 * folder must be byte for byte that other build (CI's artifact) first. */
export function signRelease(
  dist: string,
  deployment: Deployment,
  seq: number,
  key: SigningKey,
  pinned: readonly PinnedKey[],
  options: { readonly ledger?: Ledger; readonly sameAs?: string } = {},
): { readonly manifest: string } {
  if (!pinned.some((candidate) => candidate.generation === key.generation && candidate.publicKey === key.publicKey)) {
    throw new Error(`the key of generation ${key.generation} isn't pinned for ${deployment.environment}: pin it first (SIGNING.md)`);
  }
  if (options.ledger !== undefined) {
    const last = lastSigned(options.ledger, deployment);
    if (seq <= last || seq > last + MAX_SEQ_JUMP) {
      throw new Error(
        `seq ${seq} isn't one of the next ${MAX_SEQ_JUMP} after ${last}, the last this machine signed for ${deployment.environment}: check it, and see SIGNING.md`,
      );
    }
  }
  const bytes = manifestBytes(manifestFor(dist, deployment, seq));
  if (options.sameAs !== undefined) {
    assertSameBuild(dist, options.sameAs);
  }
  writeFileSync(join(dist, "manifest.json"), bytes);
  writeFileSync(join(dist, "manifest.sig"), `${JSON.stringify({ generation: key.generation, signature: key.signature(signedMessage(bytes)) })}\n`);
  if (options.ledger !== undefined) {
    writeFileSync(options.ledger.file, `${JSON.stringify({ environment: deployment.environment, keyPage: deployment.keyPage, app: deployment.app, seq })}\n`, {
      mode: 0o600,
    });
  }
  return { manifest: createHash("sha256").update(bytes).digest("hex") };
}

/** Checks, with no key, that `dist` holds a release a pinned key signed, every file as the manifest names it: what a deploy runs. */
export async function verifyFolder(dist: string, deployment: Deployment, pinned: readonly PinnedKey[]): Promise<Manifest> {
  const bytes = new Uint8Array(readFileSync(join(dist, "manifest.json")));
  const signature = readSignature(new Uint8Array(readFileSync(join(dist, "manifest.sig"))));
  if (signature === undefined || !(await verifyRelease(globalThis.crypto.subtle, pinned, bytes, signature))) {
    throw new Error(`${dist}/manifest.sig isn't a pinned ${deployment.environment} key's signature of manifest.json`);
  }
  const manifest = readManifest(bytes, deployment);
  if (manifest === undefined) {
    throw new Error(`${dist}/manifest.json isn't a ${deployment.environment} release for ${deployment.keyPage}`);
  }
  for (const file of manifest.files) {
    const path = fileOf(dist, file.path);
    if (!existsSync(path) || createHash("sha256").update(readFileSync(path)).digest("hex") !== file.sha256) {
      throw new Error(`${path} isn't the file the signed manifest names`);
    }
  }
  return manifest;
}
