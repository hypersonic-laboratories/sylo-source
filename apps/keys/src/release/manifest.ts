// The key page's release manifest (backend API rule 147): every file of one release with its SHA-256, signed by a release key kept offline.
// The key page's service worker runs a release only once its manifest verifies against a key the build pinned, its `seq` is at least the one
// it runs, and every file matches its hash (src/sw/worker.ts). This module reads and checks manifests the same way in Node (the signing
// tool, the build's tests) and in the service worker, with WebCrypto's Ed25519.
//
// The signature is Ed25519 over `sylo/v1/keys-release`, a zero byte and the manifest's exact bytes: the bytes are what is signed, and read
// only once the signature holds. The signature file is `{ "generation": n, "signature": "<128 hex digits>" }`.

/** The signature's context: no other Sylo signature starts with these bytes. */
export const SIGNING_CONTEXT = "sylo/v1/keys-release";

/** The largest `seq` a manifest may have: one signed by mistake, or by a leaked key, at a huge number would otherwise refuse every later
 * release. Far more than a deploy a day for a lifetime. */
export const MAX_SEQ = 1_000_000;
/** How far one release's `seq` may be above the one before it, for the signing tool (its own ledger) and for the service worker (the one it
 * holds). Every release is the previous one plus one in practice; this leaves room for numbers skipped by hand, not for a leap. */
export const MAX_SEQ_JUMP = 1000;

/** One file of a release: where it is served, and the SHA-256 of its bytes in lowercase hex. */
export interface ReleaseFile {
  readonly path: string;
  readonly sha256: string;
}

/** A release: the deployment it is for, its sequence number, which only goes up, and its files. */
export interface Manifest {
  readonly v: 1;
  readonly environment: string;
  readonly keyPage: string;
  readonly app: string;
  readonly seq: number;
  readonly files: readonly ReleaseFile[];
}

/** A key a build pins: its generation, and its public half in lowercase hex. At most two: the one in use and the next. */
export interface PinnedKey {
  readonly generation: number;
  readonly publicKey: string;
}

/** A signature file's members. */
export interface ReleaseSignature {
  readonly generation: number;
  readonly signature: string;
}

/** The deployment a reader expects: a manifest for any other is refused. */
export interface Deployment {
  readonly environment: string;
  readonly keyPage: string;
  readonly app: string;
}

/** The paths a release serves: the page, its script, the crypto core's module and the service worker, each built once (build.mjs). */
const PATHS = [/^\/$/, /^\/page\.[0-9a-f]{16}\.js$/, /^\/core\.[0-9a-f]{16}\.wasm$/, /^\/sw\.js$/] as const;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

function sameKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The bytes a release key signs for `manifest`. */
export function signedMessage(manifest: Uint8Array): Uint8Array<ArrayBuffer> {
  const context = new TextEncoder().encode(SIGNING_CONTEXT);
  const message = new Uint8Array(context.length + 1 + manifest.length);
  message.set(context, 0);
  message.set(manifest, context.length + 1);
  return message;
}

/** The manifest's bytes as the signing tool writes them: one line of JSON, members in this order. */
export function manifestBytes(manifest: Manifest): Uint8Array {
  const ordered = {
    v: manifest.v,
    environment: manifest.environment,
    keyPage: manifest.keyPage,
    app: manifest.app,
    seq: manifest.seq,
    files: manifest.files.map((file) => ({ path: file.path, sha256: file.sha256 })),
  };
  return new TextEncoder().encode(`${JSON.stringify(ordered)}\n`);
}

/** A file record, or undefined when it isn't one of the paths a release serves with a hash. */
function readFile(value: unknown): ReleaseFile | undefined {
  if (!isObject(value) || !sameKeys(value, ["path", "sha256"])) {
    return undefined;
  }
  const { path, sha256 } = value;
  if (typeof path !== "string" || typeof sha256 !== "string" || !HEX64.test(sha256) || !PATHS.some((pattern) => pattern.test(path))) {
    return undefined;
  }
  return { path, sha256 };
}

/** The manifest in `bytes`, when it is one for `deployment` with one file at each of the four paths; undefined otherwise. */
export function readManifest(bytes: Uint8Array, deployment: Deployment): Manifest | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (!isObject(parsed) || !sameKeys(parsed, ["v", "environment", "keyPage", "app", "seq", "files"]) || parsed.v !== 1) {
    return undefined;
  }
  const { environment, keyPage, app, seq, files } = parsed;
  if (environment !== deployment.environment || keyPage !== deployment.keyPage || app !== deployment.app) {
    return undefined;
  }
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 || seq > MAX_SEQ || !Array.isArray(files) || files.length !== PATHS.length) {
    return undefined;
  }
  const read = files.map(readFile);
  const valid = read.filter((file): file is ReleaseFile => file !== undefined);
  if (valid.length !== PATHS.length || !PATHS.every((pattern) => valid.filter((file) => pattern.test(file.path)).length === 1)) {
    return undefined;
  }
  return { v: 1, environment, keyPage, app, seq, files: valid } as Manifest;
}

/** A signature file's members, or undefined. */
export function readSignature(bytes: Uint8Array): ReleaseSignature | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (!isObject(parsed) || !sameKeys(parsed, ["generation", "signature"])) {
    return undefined;
  }
  const { generation, signature } = parsed;
  if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1 || typeof signature !== "string" || !HEX128.test(signature)) {
    return undefined;
  }
  return { generation, signature };
}

function fromHex(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Whether `signature` is a pinned key's over `manifest`: the key of the signature's generation, and no other. */
export async function verifyRelease(subtle: SubtleCrypto, pinned: readonly PinnedKey[], manifest: Uint8Array, signature: ReleaseSignature): Promise<boolean> {
  const key = pinned.find((candidate) => candidate.generation === signature.generation);
  if (key === undefined || !HEX64.test(key.publicKey)) {
    return false;
  }
  try {
    const imported = await subtle.importKey("raw", fromHex(key.publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await subtle.verify({ name: "Ed25519" }, imported, fromHex(signature.signature), signedMessage(manifest));
  } catch {
    return false;
  }
}

/** The SHA-256 of `bytes` in lowercase hex. */
export async function sha256Hex(subtle: SubtleCrypto, bytes: BufferSource): Promise<string> {
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
