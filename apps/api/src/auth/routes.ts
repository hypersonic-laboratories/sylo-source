// The sign-in routes: dev sign-in (only where the deployment is lenient), email codes, session tokens from a session, signing out, and for the demo a phone
// verified through Firebase. Their answers carry a session's secret or tokens, so none is cached, and no log line holds an address, a code, a
// secret or a token (the line a standalone server with no sender prints for a code is `printed-codes.ts`'s, outside the log).
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import {
  AUTH_BODY_LIMIT,
  type AuthErrorCode,
  authErrorStatuses,
  authPaths,
  devSignInBodySchema,
  devSignInInput,
  emailStartBodySchema,
  normalizeEmail,
  PHONE_BODY_LIMIT,
  phoneBodySchema,
  sessionBodySchema,
  verifyBodySchemas,
} from "@sylo/protocol/api/auth";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeUtf8, parseStrictJson } from "@sylo/protocol/json";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type pg from "pg";
import type * as z from "zod";
import { requesterAddressOf } from "../client-address.ts";
import { type Config, isLenient, type ReviewLogin, takesReviewLogin } from "../config.ts";
import type { CodeSendGate, NoteActive } from "../edition.ts";
import type { LogFields, Logger } from "../log.ts";
import { emailLanguage } from "../mail/language.ts";
import { acceptNonce } from "../nonces.ts";
import { listedAddresses, SignInList } from "./allowlist.ts";
import { codeKindOf, codeNotSent, codesSent, codeUnsure, newCode, takeCode } from "./email-codes.ts";
import type { PhoneVerifier } from "./firebase.ts";
import type { CodeDelivery } from "./printed-codes.ts";
import { createSession, renewSession, revokeSession, type Session, type SessionStart, sessionById } from "./sessions.ts";
import { type SessionTokens, tokenSubject } from "./tokens.ts";
import { accountFacts, markPhoneVerified, phoneVerified, userForDevName, userForEmail } from "./users.ts";

/** How far a dev sign-in's time may be from the backend's clock, as for service requests (rule 15). */
const SKEW_MS = 60_000;
const BEARER = /^Bearer ([\x21-\x7e]{1,1024})$/;

export interface AuthDeps {
  readonly pool: pg.Pool;
  readonly config: Pick<Config, "deployment" | "devSignInKeys" | "origin" | "reviewLogin" | "clientAddressHeader" | "standalone">;
  readonly tokens: SessionTokens;
  /** Gives sign-in codes (`codeDelivery`); undefined where the deployment has none, which turns email sign-in off. */
  readonly codes: CodeDelivery | undefined;
  /** Checks Firebase ID tokens; undefined without a Firebase project, which leaves phone verification unavailable. */
  readonly phone: PhoneVerifier | undefined;
  readonly now: () => number;
  readonly log: Logger;
  /** Who may ask for how many codes, and for whom: the edition's gate, which every deployment has. */
  readonly sends: CodeSendGate;
  /** Notes the account of a renewed session active that day, for the edition. */
  readonly noteActive: NoteActive;
}

/** What a start is told to wait while the review address is paused for everyone: fixed, as the pause's own end would say when someone last guessed. */
const REVIEW_PAUSE_RETRY = 600;

class Refusal extends Error {
  readonly code: AuthErrorCode;
  constructor(code: AuthErrorCode) {
    super(code);
    this.code = code;
  }
}

// Each refusal's code, for the request's log line, which never reads a body.
const refusals = new WeakMap<Response, AuthErrorCode>();

function refuse(c: Context, code: AuthErrorCode): Response {
  const response = c.json({ error: code }, authErrorStatuses[code]);
  refusals.set(response, code);
  return response;
}

function identityOf(text: string | undefined): Uint8Array | null {
  return text === undefined ? null : (decodeBase64url(text) ?? null);
}

// The body as the route's schema reads it: bytes that aren't UTF-8 or strict JSON are malformed, members the schema doesn't list refused.
async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const text = decodeUtf8(new Uint8Array(await c.req.arrayBuffer()));
  const json = text === undefined ? undefined : parseStrictJson(text);
  if (json?.ok !== true || typeof json.value !== "object" || json.value === null || Array.isArray(json.value)) {
    throw new Refusal("malformed");
  }
  const parsed = schema.safeParse(json.value);
  if (!parsed.success) {
    throw new Refusal("invalid_request");
  }
  return parsed.data;
}

interface RouteOptions {
  readonly method?: "get" | "post";
  /** The most bytes a body may hold, AUTH_BODY_LIMIT unless given. */
  readonly maxSize?: number;
}

export function addAuthRoutes(app: Hono, deps: AuthDeps): void {
  const limitOf = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => refuse(c, "too_large") });
  const route = (path: string, handle: (c: Context) => Promise<Response>, options: RouteOptions = {}): void => {
    const serve = async (c: Context) => {
      const started = performance.now();
      c.header("cache-control", "no-store");
      let response: Response | undefined;
      try {
        response = await handle(c);
      } catch (error) {
        if (!(error instanceof Refusal)) {
          throw error;
        }
        response = refuse(c, error.code);
      } finally {
        // Content-free: the route, the status and a refusal's code, never an address, a code, a name or a secret.
        const code = response === undefined ? undefined : refusals.get(response);
        deps.log.event("auth.request", { route: path, status: response?.status ?? 500, code, ms: Math.round(performance.now() - started) });
      }
      return response;
    };
    if (options.method === "get") {
      app.get(path, serve);
    } else {
      app.post(path, limitOf(options.maxSize ?? AUTH_BODY_LIMIT), serve);
    }
  };

  // The user of a live session, from its backend token, checked as the spec's routes check an app request's (rule 18).
  const signedInUser = async (c: Context): Promise<string> => {
    const [, token] = (c.req.header("authorization") ?? "").match(BEARER) ?? [];
    const now = deps.now();
    const claims = token === undefined ? undefined : deps.tokens.check(token, now);
    const sid = claims === undefined ? undefined : decodeBase64url(claims.sid);
    const session = claims === undefined || sid === undefined ? undefined : await sessionById(deps.pool, sid, claims.sub, now);
    // A companion session's backend token is taken by the backend's report route alone (rule 134), and a web device's session (rule 148) opens neither
    // sign-in fact route: a vault-only device has no use for the address or the phone, and the phone route would link a phone token to the account.
    if (session === undefined || session.grant !== null || session.web) {
      throw new Refusal("unauthenticated");
    }
    return session.user.id;
  };

  const tokensFor = (session: Session, now: number) => deps.tokens.issue(tokenSubject(session), now);

  // A standalone server's list of who may sign in, checked at the start, the verify and each renewal, and beyond these routes only where a pairing
  // approves a device or gives it a session (`unlistedAtPairing`).
  const list = deps.config.standalone === undefined ? undefined : new SignInList(deps.config.standalone);
  const allowed = listedAddresses(deps.config.standalone);
  const codeKind = codeKindOf(deps.config);
  // Content-free: that an address the list doesn't hold asked, and where, never which address.
  const unlisted = (at: "start" | "verify" | "renewal"): void => deps.log.event("auth.unlisted", { at });

  const signedIn = async (c: Context, start: SessionStart): Promise<Response> => {
    const now = deps.now();
    const { session, secret } = await createSession(deps.pool, start, now);
    const issued = tokensFor(session, now);
    deps.log.event("auth.signed_in", { method: start.method, user: start.user.id });
    return c.json({ session: encodeBase64url(secret), backendToken: issued.backend, edgeToken: issued.edge, expires: issued.expires, user: start.user.id });
  };

  route(authPaths.dev, async (c) => {
    const keys = isLenient(deps.config.deployment) ? deps.config.devSignInKeys : undefined;
    const origin = deps.config.origin;
    if (keys === undefined || origin === undefined) {
      return refuse(c, "not_found");
    }
    const body = await readBody(c, devSignInBodySchema);
    const key = keys.get(body.name);
    const signature = decodeBase64url(body.sig);
    // Signed for this backend's own origin: a host the device was pointed at can't pass the sign-in on here.
    const input = devSignInInput({ origin, env: deps.config.deployment, name: body.name, at: body.at, nonce: body.nonce, identity: body.identity });
    const publicKey = key === undefined ? undefined : createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: encodeBase64url(key) }, format: "jwk" });
    if (publicKey === undefined || signature === undefined || !verify(null, input, publicKey, signature)) {
      return refuse(c, "unauthenticated");
    }
    if (Math.abs(body.at - deps.now()) > SKEW_MS) {
      return refuse(c, "stale_request");
    }
    const nonce = decodeBase64url(body.nonce) ?? new Uint8Array();
    if (!(await acceptNonce(deps.pool, "dev", body.name, nonce, body.at))) {
      return refuse(c, "replayed_request");
    }
    return signedIn(c, { user: await userForDevName(deps.pool, body.name, deps.now()), method: "dev", identity: identityOf(body.identity) });
  });

  // The reviewers' address (`config.reviewLogin`): its challenge holds the fixed code, and nothing is sent. Checked against the deployment and its
  // rule for the address again here, as the dev route is, so a config that somehow held one it refuses still sends a code like any other address.
  const reviewLogin = () => {
    const held = deps.config.reviewLogin;
    return held !== undefined && takesReviewLogin(deps.config.deployment, held.email) ? held : undefined;
  };
  const reviewFor = (email: string) => (reviewLogin()?.email === email ? reviewLogin() : undefined);

  const sourceOf = (c: Context): string | undefined => requesterAddressOf(c, deps.config.clientAddressHeader);

  // Tells one asker's lines from another's without holding a source address: a hash under a salt this process alone has, gone at its next start.
  const tagSalt = randomBytes(16);
  const sourceTag = (source: string | undefined): string =>
    source === undefined ? "none" : createHash("sha256").update(tagSalt).update(source).digest("hex").slice(0, 8);

  // Every step on the review address, content-free: the step, its outcome and the asker's tag; never the address, the source or the code.
  const reviewEvent = (c: Context, fields: LogFields): void => {
    deps.log.event("auth.review_login", { ...fields, source: sourceTag(sourceOf(c)) });
  };

  // A sign-in code that the edition's gate stops (the source, mailbox and domain limits, then the backend's), as its refusal; undefined when it may go on.
  const sendLimit = async (c: Context, email: string, now: number, review: boolean): Promise<Response | undefined> => {
    const source = sourceOf(c);
    const asked = deps.sends.ask(source, email, now, review);
    // The backend-wide stop is checked after the asker's own limits, so a flood meets its source's limit first and costs the database no count; the
    // mailbox it was counted against is let off again, so a person who retries during the stop has nothing used up when it clears.
    const limited = asked ?? deps.sends.overall(await codesSent(deps.pool, now, reviewLogin()?.email));
    if (asked === undefined && limited !== undefined) {
      deps.sends.refused(email, now);
    }
    if (limited === undefined) {
      return undefined;
    }
    // Content-free: which limit, never the source or the address.
    deps.log.event("auth.send_limited", { limit: limited.limit });
    c.header("retry-after", String(limited.retryAfter));
    return refuse(c, "rate_limited");
  };

  // Only a send the service refused stops counting; one that may have gone out counts, so a slow service can't lift the day's limit.
  const sendFailed = async (
    c: Context,
    failed: { readonly email: string; readonly now: number; readonly challenge: Uint8Array; readonly refused: boolean },
  ): Promise<Response> => {
    await (failed.refused ? codeNotSent(deps.pool, failed.challenge) : codeUnsure(deps.pool, failed.challenge));
    if (failed.refused) {
      deps.sends.refused(failed.email, failed.now);
    }
    return refuse(c, "email_failed");
  };

  // `paused` is the address's own count of wrong codes, which stops everyone; `stopped` is this asker's, which stops them alone.
  const reviewLimited = (c: Context, reason: "paused" | "stopped", retryAfter: number): Response => {
    reviewEvent(c, { step: "refused", at: "start", reason });
    c.header("retry-after", String(retryAfter));
    return refuse(c, "rate_limited");
  };

  // The review address's challenge, which holds its fixed code and goes in no email; none for an asker their own wrong codes on it stopped.
  const reviewStart = async (c: Context, review: ReviewLogin, now: number): Promise<Response> => {
    const stopped = deps.sends.reviewStopped(sourceOf(c), now);
    if (stopped !== undefined) {
      return reviewLimited(c, "stopped", stopped);
    }
    // Its language is kept as anyone's is (rule 210), though no email goes: the reviewer's account is what anyone's would be.
    const created = await newCode(deps.pool, review.email, now, { fixed: review.code }, emailLanguage(c.req.header("accept-language")));
    if (created === "review_paused") {
      return reviewLimited(c, "paused", REVIEW_PAUSE_RETRY);
    }
    if (created === "rate_limited") {
      return refuse(c, "rate_limited");
    }
    reviewEvent(c, { step: "started" });
    return c.json({ challenge: encodeBase64url(created.challenge) });
  };

  route(authPaths.emailStart, async (c) => {
    const delivery = deps.codes;
    if (delivery === undefined) {
      return refuse(c, "email_unavailable");
    }
    const email = normalizeEmail((await readBody(c, emailStartBodySchema)).email);
    const now = deps.now();
    const review = reviewFor(email);
    const limited = await sendLimit(c, email, now, review !== undefined);
    if (limited !== undefined) {
      return limited;
    }
    // Past the limits a listed address meets, and counted against its source and itself as any ask is, so its asks meet the same refusal on the same
    // ask; nothing is kept, sent or printed for it.
    if (list !== undefined && !list.allows(email)) {
      unlisted("start");
      return c.json({ challenge: encodeBase64url(list.unlistedChallenge(now)) });
    }
    if (review !== undefined) {
      return reviewStart(c, review, now);
    }
    const language = emailLanguage(c.req.header("accept-language"));
    const created = await newCode(deps.pool, email, now, { kind: codeKind }, language);
    if (created === "rate_limited" || created === "review_paused") {
      return refuse(c, "rate_limited");
    }
    // The sending service, or the printed line, gets the address and the code, never the challenge id, which goes to the client alone.
    const sent = await delivery.deliver(email, created.code, language);
    return sent === "sent"
      ? c.json({ challenge: encodeBase64url(created.challenge) })
      : sendFailed(c, { email, now, challenge: created.challenge, refused: sent === "refused" });
  });

  route(authPaths.emailVerify, async (c) => {
    if (deps.codes === undefined) {
      return refuse(c, "email_unavailable");
    }
    // The other kind's code is refused here, as any body of another shape is, before any challenge is looked at.
    const body = await readBody(c, verifyBodySchemas[codeKind]);
    const now = deps.now();
    const source = sourceOf(c);
    const review = reviewLogin();
    // A wrong code on the review address is counted against its asker and logged, so hammering at its fixed code shows and stops.
    const taken = await takeCode(deps.pool, decodeBase64url(body.challenge) ?? new Uint8Array(), body.code, now, {
      review: review === undefined ? undefined : { email: review.email, stopped: () => deps.sends.reviewStopped(source, now) !== undefined },
      wrong: (email, burned) => {
        if (reviewFor(email) !== undefined) {
          deps.sends.reviewWrong(source, now);
          reviewEvent(c, { step: "wrong_code", burned });
        }
      },
      list,
      unlisted: () => unlisted("verify"),
    });
    // The code was not looked at. Answered as a challenge that takes no code any more: the app asks for a new one, and that start says to wait.
    if (taken === "review_paused" || taken === "review_stopped") {
      reviewEvent(c, { step: "refused", at: "verify", reason: taken === "review_paused" ? "paused" : "stopped" });
      return refuse(c, "code_expired");
    }
    if (typeof taken === "string") {
      return refuse(c, taken);
    }
    if (reviewFor(taken.email) !== undefined) {
      reviewEvent(c, { step: "signed_in" });
    }
    return signedIn(c, { user: await userForEmail(deps.pool, taken.email, deps.now(), taken.lang), method: "email", identity: identityOf(body.identity) });
  });

  route(authPaths.token, async (c) => {
    const body = await readBody(c, sessionBodySchema);
    const now = deps.now();
    const session = await renewSession(deps.pool, decodeBase64url(body.session) ?? new Uint8Array(), now, deps.noteActive, allowed);
    if (session === "unlisted") {
      unlisted("renewal");
    }
    if (session === undefined || session === "unlisted") {
      return refuse(c, "unauthenticated");
    }
    const issued = tokensFor(session, now);
    return c.json({ backendToken: issued.backend, edgeToken: issued.edge, expires: issued.expires });
  });

  // Answers {} whether or not the session was live, so a retry after a lost answer gets what the first try got.
  route(authPaths.signOut, async (c) => {
    const body = await readBody(c, sessionBodySchema);
    await revokeSession(deps.pool, decodeBase64url(body.session) ?? new Uint8Array(), deps.now());
    return c.json({});
  });

  // For the demo only: the ID token Firebase's phone step gave the app marks the session's user phone-verified. Only the time is kept.
  route(
    authPaths.phone,
    async (c) => {
      const user = await signedInUser(c);
      const verifier = deps.phone;
      if (verifier === undefined) {
        return refuse(c, "phone_unavailable");
      }
      const body = await readBody(c, phoneBodySchema);
      const now = deps.now();
      const checked = await verifier.check(body.idToken, now);
      if (checked === "unavailable") {
        return refuse(c, "phone_unavailable");
      }
      if (!checked.ok) {
        deps.log.event("phone.refused", { reason: checked.reason });
        return refuse(c, "phone_refused");
      }
      return c.json({ phoneVerified: await markPhoneVerified(deps.pool, user, now) });
    },
    { maxSize: PHONE_BODY_LIMIT },
  );

  route(authPaths.phone, async (c) => c.json({ phoneVerified: await phoneVerified(deps.pool, await signedInUser(c)) }), { method: "get" });

  // The session's own user's facts, to that user alone: the address they signed in with, never another's.
  route(authPaths.account, async (c) => c.json(await accountFacts(deps.pool, await signedInUser(c))), { method: "get" });
}
