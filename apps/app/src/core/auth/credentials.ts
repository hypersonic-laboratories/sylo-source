// What this device connects to its Sylo with, kept in the device's store: a session from email sign-in, whose secret renews the short-lived
// tokens, or, where the edge takes them (local), a dev token standing in for sign-in, as the terminal client uses one.
import { DEV_NAME } from "@sylo/protocol/api/auth";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { NoCredentials } from "../chat/connection.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { orderedKey } from "../platform/ordered-key.ts";
import { type Enroll, SessionTokenSource } from "./session-tokens.ts";
import type { SignInClient } from "./sign-in-client.ts";

/** The edge Worker's rule for a dev token. */
export const DEV_TOKEN = /^[A-Za-z0-9_-]{32,256}$/;

export type Credential =
  | { readonly kind: "dev"; readonly token: string }
  /**
   * `session` is base64url of the session's 32-byte secret, kept in this device's store and sent only to the backend that made it: in each
   * token renewal and the sign-out (on an install pinned to a person's server, each right after a proof of that server).
   */
  | { readonly kind: "session"; readonly session: string; readonly user: string };

/** Where the sign-in lies in the device's store (on the web, local storage: src/lazy/prefetch.web.ts reads whether there is one before the app is up). */
export const CREDENTIAL_KEY = "sylo.credential";

export type DevTokenProblem = "empty" | "malformed";

export function devTokenProblem(text: string): DevTokenProblem | undefined {
  if (text.trim() === "") {
    return "empty";
  }
  return DEV_TOKEN.test(text.trim()) ? undefined : "malformed";
}

export async function loadCredential(store: DeviceStore): Promise<Credential | undefined> {
  const text = await store.get(CREDENTIAL_KEY);
  const value = text === undefined ? undefined : parse(text);
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const kind = Reflect.get(value, "kind");
  if (kind === "dev") {
    const token = Reflect.get(value, "token");
    return typeof token === "string" && DEV_TOKEN.test(token) ? { kind: "dev", token } : undefined;
  }
  if (kind === "session") {
    const session = Reflect.get(value, "session");
    const user = Reflect.get(value, "user");
    const isSession = typeof session === "string" && decodeBase64url(session)?.length === 32;
    return isSession && typeof user === "string" && DEV_NAME.test(user) ? { kind: "session", session, user } : undefined;
  }
  return undefined;
}

// The sign-in's writes and deletes keep their order (core/platform/ordered-key.ts): a session the sign-in page is still keeping when the
// person signs out (signin/flow.ts keeps it as the code is right) can't land after the delete and sign them back in at the next launch.
const credentialKey = orderedKey(CREDENTIAL_KEY);

export function saveCredential(store: DeviceStore, credential: Credential): Promise<void> {
  return credentialKey.write(store, JSON.stringify(credential));
}

/** In its turn after any save asked for before it, which can't land after it. */
export function forgetCredential(store: DeviceStore): Promise<void> {
  return credentialKey.write(store, undefined);
}

/**
 * What the connection asks for a token on each attempt. A session needs the backend that issued it, to renew its tokens, and enrolls this
 * device when its user has no account yet, where `enroll` is given.
 */
export function tokenSource(credential: Credential | undefined, client: SignInClient | undefined, enroll?: Enroll): () => Promise<string> {
  return edgeTokens(credential, sessionTokens(credential, client, enroll));
}

/** A session's tokens, for the edge and the backend alike, or undefined for a dev token or no session. */
export function sessionTokens(credential: Credential | undefined, client: SignInClient | undefined, enroll?: Enroll): SessionTokenSource | undefined {
  return credential?.kind === "session" && client !== undefined
    ? new SessionTokenSource(client, credential.session, enroll === undefined ? {} : { enroll })
    : undefined;
}

/** As `tokenSource`, from the session's tokens `sessionTokens` made, so that the backend's calls share their renewals. */
export function edgeTokens(credential: Credential | undefined, sessions: SessionTokenSource | undefined): () => Promise<string> {
  if (credential?.kind === "dev") {
    return () => Promise.resolve(credential.token);
  }
  if (sessions === undefined) {
    return () => Promise.reject(new NoCredentials("signed_out"));
  }
  return () => sessions.edgeToken();
}

/** As `edgeTokens`, the token already held, if there is one valid for more than a minute: never waits, never renews (./session-tokens.ts `held`). */
export function heldEdgeToken(credential: Credential | undefined, sessions: SessionTokenSource | undefined): () => string | undefined {
  if (credential?.kind === "dev") {
    return () => credential.token;
  }
  return () => sessions?.held();
}

// What a store held may be anything; a value that isn't JSON is no credential.
function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
