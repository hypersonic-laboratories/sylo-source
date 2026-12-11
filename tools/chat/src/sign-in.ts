// Dev sign-in for the terminal client, on a deployment whose backend signs people in (staging): the dev user's own Ed25519 key signs the
// request, the backend answers with a session, and session tokens come from that session as they expire. Nothing here prints or logs a key, a
// session's secret or a token, and no error carries a file's text.
import { createPrivateKey, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { authPaths, DEV_NAME, devSignInInput, signedInSchema, tokenSchema } from "@sylo/protocol/api/auth";
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { deploymentOf, type Environment } from "./options.ts";

/** Overrides the backend's address for any environment. */
export const API_ENV = "SYLO_API_URL";
/** Renew a token this long before it expires, so one never runs out mid-handshake. */
const RENEW_BEFORE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
// The DER of an Ed25519 private key in PKCS #8 is these 16 bytes, then the 32-byte seed (RFC 8410).
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** A sign-in problem, worded with paths, names and statuses only. */
export class SignInError extends Error {
  override readonly name = "SignInError";
}

/** `~/.sylo/dev-sign-in-<env>.json`: each dev user's sign-in key, a JSON object from dev name to base64url of the 32-byte Ed25519 seed. */
export function devKeyFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `dev-sign-in-${env}.json`);
}

/** `~/.sylo/sessions-<env>.json`: each dev user's session, a JSON object from dev name to `{"session": <base64url of its secret>}`. */
export function sessionFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `sessions-${env}.json`);
}

/** What a response schema offers: zod's `safeParse`, which the answers' schemas in @sylo/protocol have. */
interface Schema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

export interface Files {
  readonly readText: (path: string) => string;
  readonly writeText: (path: string, text: string) => void;
}

/**
 * The files as they are on disk; a file is written whole, through a temporary one made new each time. On POSIX the file and its folder are
 * its owner's alone (0600, 0700). On Windows modes do nothing: the folder's ACL, inherited from the user's profile, decides who reads it, and
 * docs/ops/secrets.md ("Who can read the token files") checks it.
 */
export const diskFiles: Files = {
  readText: (path) => readFileSync(path, "utf8"),
  writeText: (path, text) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    // A temporary file left from before would keep its old mode: the write below creates it anew.
    rmSync(temporary, { force: true });
    writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  },
};

/** A JSON object file, or none when it isn't there. Anything else refuses, without the file's text, which holds secrets. */
export function readObjectFile(files: Files, path: string): Record<string, unknown> {
  let text: string;
  try {
    text = files.readText(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return {};
    }
    throw new SignInError(`couldn't read ${path}`, { cause: error });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SignInError(`${path} must hold a JSON object; nothing was changed`);
  }
  return value as Record<string, unknown>;
}

export function ed25519PrivateKey(seed: Uint8Array): KeyObject {
  return createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
}

/** A new dev sign-in key: its seed, kept in the key file, and its public half, which the backend's `DEV_SIGN_IN_KEYS` lists. */
export function newDevKey(): { readonly seed: Uint8Array; readonly publicKey: Uint8Array } {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { seed: decodeBase64url(String(jwk.d)) ?? new Uint8Array(), publicKey: decodeBase64url(String(jwk.x)) ?? new Uint8Array() };
}

export interface SessionInput {
  readonly home: string;
  readonly env: Environment;
  /** The dev user's name, as `DEV_SIGN_IN_KEYS` lists it. */
  readonly user: string;
  /** The backend's origin, such as `https://api.example.com`. */
  readonly api: string;
  /** The identity public key of the device that will make the user's account, which a sign-in names: its genesis must name the same. */
  readonly identity?: () => Promise<Uint8Array>;
  readonly files?: Files;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/**
 * A session's pair of tokens and what they say about where they reach: the edge token goes only to the edge, the backend token only to the
 * backend, and each side refuses the other's.
 */
export interface TokenInfo {
  readonly edgeToken: string;
  readonly backendToken: string;
  readonly expires: number;
  /** The account the token's user has, or undefined before their first device enrolls. */
  readonly account: string | undefined;
}

/**
 * A dev sign-in request, signed with the user's key, for a backend to take once: its origin as this device addresses it is in the signature, so a host it was
 * pointed at by mistake can't pass the sign-in on, and a fresh nonce makes it one-time (the backend also refuses one more than a minute old).
 */
export function signDevSignIn(input: {
  readonly seed: Uint8Array;
  readonly api: string;
  readonly env: Environment;
  readonly user: string;
  readonly at: number;
  readonly identity?: string | undefined;
}): { name: string; at: number; nonce: string; identity?: string; sig: string } {
  const nonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
  const fields = { origin: new URL(input.api).origin, env: deploymentOf(input.env), name: input.user, at: input.at, nonce, identity: input.identity };
  const sig = encodeBase64url(sign(null, devSignInInput(fields), ed25519PrivateKey(input.seed)));
  return { name: input.user, at: input.at, nonce, ...(input.identity === undefined ? {} : { identity: input.identity }), sig };
}

/**
 * A dev user's session on one backend: the secret, kept in the sessions file across runs, and the current token, kept in memory only. A session
 * the backend no longer takes (signed out, expired) is replaced by signing in again.
 */
export class DevSession {
  readonly #input: SessionInput;
  readonly #files: Files;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  #current: TokenInfo | undefined;

  constructor(input: SessionInput) {
    if (!DEV_NAME.test(input.user)) {
      throw new SignInError(`${input.user} isn't a dev user's name: 1 to 64 letters, digits, - and _`);
    }
    this.#input = input;
    this.#files = input.files ?? diskFiles;
    this.#fetch = input.fetch ?? fetch;
    this.#now = input.now ?? Date.now;
  }

  /** Where the session comes from, for messages: the user and the backend's host, never a secret. */
  get source(): string {
    return `${this.#input.user}'s session on ${new URL(this.#input.api).host}`;
  }

  /** A token valid for at least another minute: the one held, one renewed from the session, or one from a new sign-in. */
  async token(): Promise<TokenInfo> {
    const current = this.#current;
    if (current !== undefined && current.expires - RENEW_BEFORE_MS > this.#now()) {
      return current;
    }
    const secret = this.#savedSecret();
    const renewed = secret === undefined ? undefined : await this.#renew(secret);
    this.#current = renewed ?? (await this.#signIn());
    return this.#current;
  }

  /**
   * A new sign-in, the saved session ended and forgotten first: for a session whose sign-in named an identity this device no longer has (its
   * device file lost or replaced), under which the backend would refuse this device's genesis however often the session renewed.
   */
  async signInAgain(): Promise<TokenInfo> {
    const secret = this.#savedSecret();
    if (secret !== undefined) {
      // Ending it is a courtesy: unended, it runs out 30 days after its last renewal, which nothing here makes again.
      await this.#post(authPaths.signOut, { session: secret }).catch(() => undefined);
      const path = sessionFile(this.#input.home, this.#input.env);
      const { [this.#input.user]: _forgotten, ...others } = readObjectFile(this.#files, path);
      this.#files.writeText(path, `${JSON.stringify(others, null, 2)}\n`);
    }
    this.#current = undefined;
    this.#current = await this.#signIn();
    return this.#current;
  }

  /** A new token from the session, whatever the one held says: after the user's account began, so the token names it. */
  async renewed(): Promise<TokenInfo> {
    this.#current = undefined;
    return this.token();
  }

  #savedSecret(): string | undefined {
    const entry = readObjectFile(this.#files, sessionFile(this.#input.home, this.#input.env))[this.#input.user];
    const secret = typeof entry === "object" && entry !== null ? Reflect.get(entry, "session") : undefined;
    return typeof secret === "string" && decodeBase64url(secret)?.length === 32 ? secret : undefined;
  }

  // A session the backend refuses (401) gives way to a new sign-in; any other failure is reported.
  async #renew(secret: string): Promise<TokenInfo | undefined> {
    const answer = await this.#post(authPaths.token, { session: secret });
    if (answer.status === 401) {
      return undefined;
    }
    return info(this.#parse(answer, tokenSchema, "renewing the session token"));
  }

  async #signIn(): Promise<TokenInfo> {
    const keyPath = devKeyFile(this.#input.home, this.#input.env);
    const seedText = readObjectFile(this.#files, keyPath)[this.#input.user];
    const seed = typeof seedText === "string" ? decodeBase64url(seedText) : undefined;
    if (seed?.length !== 32) {
      throw new SignInError(
        `${keyPath} has no sign-in key for ${this.#input.user}: make one with pnpm --filter @sylo/chat dev-key --env ${this.#input.env} ${this.#input.user}`,
      );
    }
    const identityKey = this.#input.identity === undefined ? undefined : await this.#input.identity();
    const identity = identityKey === undefined ? undefined : encodeBase64url(identityKey);
    const body = signDevSignIn({ seed, api: this.#input.api, env: this.#input.env, user: this.#input.user, at: this.#now(), identity });
    const answer = await this.#post(authPaths.dev, body);
    const signedIn = this.#parse(answer, signedInSchema, "signing in");
    const path = sessionFile(this.#input.home, this.#input.env);
    const sessions = readObjectFile(this.#files, path);
    this.#files.writeText(path, `${JSON.stringify({ ...sessions, [this.#input.user]: { session: signedIn.session } }, null, 2)}\n`);
    return info(signedIn);
  }

  async #post(path: string, body: unknown): Promise<{ readonly status: number; readonly json: unknown }> {
    let response: Response;
    try {
      response = await this.#fetch(new URL(path, this.#input.api), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SignInError(`couldn't reach the backend at ${new URL(this.#input.api).host}`, { cause: error });
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, json };
  }

  #parse<T>(answer: { readonly status: number; readonly json: unknown }, schema: Schema<T>, doing: string): T {
    if (answer.status !== 200) {
      const code = typeof answer.json === "object" && answer.json !== null ? Reflect.get(answer.json, "error") : undefined;
      const said = typeof code === "string" && /^[a-z_]{1,40}$/.test(code) ? ` (${code})` : "";
      throw new SignInError(`${new URL(this.#input.api).host} refused ${doing} for ${this.#input.user}: HTTP ${answer.status}${said}`);
    }
    const parsed = schema.safeParse(answer.json);
    if (!parsed.success) {
      throw new SignInError(`${new URL(this.#input.api).host} answered ${doing} with something that isn't a session token`);
    }
    return parsed.data;
  }
}

function info(answer: { readonly edgeToken: string; readonly backendToken: string; readonly expires: number }): TokenInfo {
  const parsed = parseSessionToken(answer.edgeToken);
  return { edgeToken: answer.edgeToken, backendToken: answer.backendToken, expires: answer.expires, account: parsed.ok ? parsed.claims.acct : undefined };
}
