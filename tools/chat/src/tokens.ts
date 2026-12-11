import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import type { Environment } from "./options.ts";

/** Overrides the token file: a dev token for whichever user it signs in. */
export const TOKEN_ENV = "SYLO_DEV_TOKEN";
// The edge Worker's rule for a dev token.
const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;

/** A token problem, worded with the file and the user id only: no message ever holds a token or the file's text. */
export class TokenError extends Error {
  override readonly name = "TokenError";
}

export interface DevToken {
  readonly token: string;
  /** Where the token came from, for messages. */
  readonly source: string;
  /** The user the token signs in, when the token file says; a token from the environment doesn't. */
  readonly userId: string | undefined;
}

export interface TokenInput {
  readonly home: string;
  readonly env: Environment;
  readonly user: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly readText?: (path: string) => string;
}

/** `~/.sylo/dev-tokens-<env>.json`: a JSON object from each dev token to the user id it signs in, as the edge Worker's `DEV_TOKENS` holds them. */
export function tokenFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `dev-tokens-${env}.json`);
}

export function loadToken(input: TokenInput): DevToken {
  const fromEnv = input.environ[TOKEN_ENV];
  if (fromEnv !== undefined && fromEnv !== "") {
    if (!TOKEN.test(fromEnv)) {
      throw new TokenError(`${TOKEN_ENV} isn't a dev token: those are 32 to 256 letters, digits, - and _`);
    }
    return { token: fromEnv, source: TOKEN_ENV, userId: undefined };
  }
  const path = tokenFile(input.home, input.env);
  const tokens = parseTokens(readTokenFile(path, input.readText ?? ((file) => readFileSync(file, "utf8"))), path);
  if (tokens.has(input.user)) {
    throw new TokenError(`${path} maps user ids to tokens; it should map each token to its user id, like the edge Worker's DEV_TOKENS`);
  }
  const token = [...tokens].find(([, userId]) => userId === input.user)?.[0];
  if (token === undefined) {
    throw new TokenError(`${path} has no token for ${input.user}`);
  }
  if (!TOKEN.test(token)) {
    throw new TokenError(`the token for ${input.user} in ${path} isn't a dev token: those are 32 to 256 letters, digits, - and _`);
  }
  return { token, source: `the token for ${input.user} in ${path}`, userId: input.user };
}

function readTokenFile(path: string, readText: (path: string) => string): string {
  try {
    return readText(path);
  } catch (error) {
    const isMissing = error instanceof Error && "code" in error && error.code === "ENOENT";
    throw new TokenError(isMissing ? `there's no token file at ${path}` : `couldn't read ${path}`, { cause: error });
  }
}

function parseTokens(text: string, path: string): ReadonlyMap<string, unknown> {
  const value = parseJson(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TokenError(`${path} must hold a JSON object from each dev token to its user id`);
  }
  return new Map(Object.entries(value));
}

// JSON.parse's errors quote the text around the fault, which here is a token: the error is dropped, never passed on as a cause.
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
