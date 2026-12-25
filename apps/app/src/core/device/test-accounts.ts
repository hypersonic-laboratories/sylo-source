// For tests only: a backend of several people, applying the rules a phone meets when more than one account signs in on it. A sign-in names an
// identity; a person's account starts only from a genesis under that identity and never from another person's (backend API spec, rule 22); a
// person with no account has no chain, devices or recovery wrap (rule 10, `no_bundle`); a write takes a request proof by a device their newest
// head lists (rule 86); a wrap is sealed with their own account's context (rule 96). Tokens are session tokens naming the account once it exists.
import type { SyloCrypto } from "@sylo/crypto";
import { type Decoded, sameValue } from "@sylo/protocol/api/rules";
import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { FetchFn } from "./enroll.ts";

export interface Person {
  readonly id: string;
  /** The account id, base64url, once a genesis started it. */
  account: string | undefined;
  readonly heads: Uint8Array[];
  wrap: Uint8Array | undefined;
  readonly registered: Set<string>;
  /** The person's deletion while it waits (rules 117 to 120): when it is due, and the proof that asked for it, base64url. */
  deletion: { readonly requested: number; readonly due: number; readonly device: string; readonly proof: string } | undefined;
}

interface Session {
  readonly person: Person;
  /** The identity the sign-in named, base64url, or null for none. */
  readonly identity: string | null;
}

export interface AccountsBackend {
  readonly fetch: FetchFn;
  /** A sign-in by `email` naming `identity`, or none: the session's secret, and the person's id. The person is made at their first. */
  signIn(email: string, identity: string | undefined): { readonly session: string; readonly user: string };
  person(email: string): Person;
  /** Every answer to an app request, as `PUT /v1/ark-wrap 409 no_bundle`. */
  readonly answered: string[];
  /**
   * The purge of `email`'s person (rule 121): every session ended, the person gone, so the address signs in as someone new, and the account
   * kept as deleted, whose genesis is refused `account_deleted` (rule 123).
   */
  purge(email: string): void;
  /** Ends every session of `email`'s person, as time or another device does; the person and the account stay. */
  endSessions(email: string): void;
}

/** How long a deletion waits here: a minute, as a test environment may set (rule 117). */
export const DELETION_WAIT_MS = 60_000;

const LIFETIME_MS = 600_000;
/** Whether an account was purged, asked with no credential (rule 123). */
const PURGED_PATH = "/v1/purged/";

export function accountsBackend(checker: SyloCrypto): AccountsBackend {
  const people = new Map<string, Person>();
  const sessions = new Map<string, Session>();
  const issued = new Map<string, string>();
  const answered: string[] = [];
  const deletedAccounts = new Set<string>();
  // Counters rather than sizes, as a purge removes people and sessions.
  let signIns = 0;
  let newcomers = 0;

  const answer = (route: string, status: number, body: Record<string, unknown>): Response => {
    answered.push(`${route} ${status}${typeof body.error === "string" ? ` ${body.error}` : ""}`);
    return Response.json(body, { status });
  };

  const tokens = (secret: string): Response => {
    const session = sessions.get(secret);
    if (session === undefined) {
      return Response.json({ error: "unauthenticated" }, { status: 401 });
    }
    const now = Date.now();
    const account = session.person.account === undefined ? {} : { acct: session.person.account, slot: "main" as const };
    const sid = new Uint8Array(16);
    // one per session, as the API mints it: a renewed token is the same session's
    new DataView(sid.buffer).setUint32(0, Number(secret.replace(/^session-/, "")));
    const claims = { sid: encodeBase64url(sid), sub: session.person.id, ...account, env: "staging", iat: now };
    const sign = (aud: "backend" | "edge") => joinSessionToken("k", encodeSessionClaims({ ...claims, aud, exp: now + LIFETIME_MS }), new Uint8Array(64));
    const backendToken = sign("backend");
    issued.set(backendToken, secret);
    return Response.json({ backendToken, edgeToken: sign("edge"), expires: now + LIFETIME_MS });
  };

  /** The device whose proof covers this exact request, base64url, by the person's chain (rule 86), or undefined. */
  const proven = (
    person: Person,
    request: { readonly method: string; readonly target: string; readonly body: string },
    proof: string | null,
    presence = false,
  ) => {
    const opened = checker.openChain({ heads: person.heads, pinned: null });
    if (!opened.ok || proof === null) {
      return undefined;
    }
    const digest = checker.requestDigest({ method: request.method, target: request.target, body: new TextEncoder().encode(request.body) });
    const verified = opened.chain.verifyRequestProof({ proof: decodeBase64url(proof) ?? new Uint8Array(), request: digest, presence });
    return verified.ok ? encodeBase64url(verified.device) : undefined;
  };

  /** A deletion as `get_deletion` answers it, or none. */
  const deletionAnswer = (person: Person) => (person.deletion === undefined ? {} : { deletion: { ...person.deletion, started: false } });

  /** Rules 118 and 119: asking and cancelling, each with a presence key's proof for exactly the request. */
  const changeDeletion = (
    route: string,
    person: Person,
    request: { readonly method: string; readonly target: string; readonly body: string },
    proof: string | null,
  ) => {
    const device = proven(person, request, proof, true);
    if (device === undefined) {
      return answer(route, 401, { error: "proof_refused", detail: "wrong_key_role" });
    }
    if (request.method === "DELETE") {
      person.deletion = undefined;
      return answer(route, 200, {});
    }
    const now = Date.now();
    person.deletion ??= { requested: now, due: now + DELETION_WAIT_MS, device, proof: proof ?? "" };
    return answer(route, 200, deletionAnswer(person));
  };

  /** Rule 22's refusals of a head at `seq` by where it falls in the person's chain, or undefined when it comes next. */
  const misplaced = (route: string, person: Person, seq: number, head: Uint8Array): Response | undefined => {
    const stored = person.heads[seq];
    if (stored !== undefined && sameValue(stored, head)) {
      return answer(route, 200, { seq, id: "x" });
    }
    if (person.heads.length > 0 && seq < person.heads.length) {
      return answer(route, 409, { error: "head_conflict" });
    }
    return seq === person.heads.length ? undefined : answer(route, 400, { error: "bundle_refused", detail: "chain_broken" });
  };

  /** Rule 22's last steps for a genesis: the identity the sign-in named, then an account id no other person has. Undefined when it starts. */
  const unstarted = (route: string, session: Session, identity: Uint8Array, account: string): Response | undefined => {
    if (session.identity !== encodeBase64url(identity)) {
      return answer(route, 400, { error: "bundle_refused", detail: "key_mismatch" });
    }
    if (deletedAccounts.has(account)) {
      return answer(route, 409, { error: "account_deleted" });
    }
    return [...people.values()].some((other) => other.account === account) ? answer(route, 409, { error: "account_taken" }) : undefined;
  };

  const postHead = (route: string, session: Session, head: Uint8Array): Response => {
    const { person } = session;
    const decoded = checker.decodeObject("bundle", head);
    if (!decoded.ok) {
      return answer(route, 400, { error: "bundle_refused", detail: decoded.code });
    }
    const seq = Number(decoded.object.seq);
    const refused = misplaced(route, person, seq, head);
    if (refused !== undefined) {
      return refused;
    }
    const opened = checker.openChain({ heads: [...person.heads, head], pinned: null });
    if (!opened.ok) {
      return answer(route, 400, { error: "bundle_refused", detail: opened.code });
    }
    const account = encodeBase64url(opened.chain.last().account);
    const notStarted = seq === 0 ? unstarted(route, session, opened.chain.last().identity, account) : undefined;
    if (notStarted !== undefined) {
      return notStarted;
    }
    person.account ??= account;
    person.heads.push(head);
    return answer(route, 200, { seq, id: "x" });
  };

  const putWrap = (
    route: string,
    person: Person,
    request: { readonly method: string; readonly target: string; readonly body: string },
    proof: string | null,
  ) => {
    if (proven(person, request, proof) === undefined) {
      return answer(route, 401, { error: "proof_refused" });
    }
    const wrap = decodeBase64url(JSON.parse(request.body).wrap) ?? new Uint8Array();
    const decoded = checker.decodeObject("envelope", wrap);
    if (!decoded.ok) {
      return answer(route, 400, { error: "invalid_envelope", detail: decoded.code });
    }
    const context = { use: "ark-wrap", account: decodeBase64url(person.account ?? "") ?? new Uint8Array(), method: "recovery" };
    // A context holds only text, integers and bytes (crypto objects spec, rule 11), all of which `Decoded` takes.
    if (!sameValue(decoded.object.ctx as Decoded, context)) {
      return answer(route, 400, { error: "wrong_context" });
    }
    if (decoded.object.auth !== true) {
      return answer(route, 400, { error: "not_authenticated" });
    }
    person.wrap = wrap;
    return answer(route, 200, { id: encodeBase64url(decoded.id), at: Date.now() });
  };

  /** The routes that need the person's account, once they have one. */
  const serve = (route: string, person: Person, request: { readonly method: string; readonly target: string; readonly body: string }, proof: string | null) => {
    switch (route) {
      case "GET /v1/bundle": {
        const from = Number(new URLSearchParams(request.target.split("?")[1] ?? "").get("from") ?? "0");
        return answer(route, 200, { heads: person.heads.slice(from).map(encodeBase64url) });
      }
      case "PUT /v1/devices/{device}": {
        const device = request.target.split("/").at(-1) ?? "";
        if (proven(person, request, proof) !== device) {
          return answer(route, 403, { error: "wrong_device" });
        }
        person.registered.add(device);
        return answer(route, 200, { device, platform: JSON.parse(request.body).platform, at: Date.now() });
      }
      case "GET /v1/ark-wrap":
        return person.wrap === undefined
          ? answer(route, 404, { error: "wrap_not_found" })
          : answer(route, 200, { wrap: encodeBase64url(person.wrap), id: encodeBase64url(new Uint8Array(32)), at: Date.now() });
      case "PUT /v1/ark-wrap":
        return putWrap(route, person, request, proof);
      case "GET /v1/deletion":
        return answer(route, 200, deletionAnswer(person));
      case "POST /v1/deletion":
      case "DELETE /v1/deletion":
        return changeDeletion(route, person, request, proof);
      default:
        return answer(route, 404, { error: "not_found" });
    }
  };

  const endSessions = (person: Person | undefined): void => {
    for (const [secret, session] of sessions) {
      if (session.person === person) {
        sessions.delete(secret);
      }
    }
  };

  /** The session a request's backend token was issued to. */
  const sessionOf = (headers: Headers): Session | undefined => {
    const secret = issued.get((headers.get("authorization") ?? "").replace(/^Bearer /, ""));
    return secret === undefined ? undefined : sessions.get(secret);
  };

  /** The routes that take no session's token: a renewal, and whether an account was purged. */
  const withoutSession = (pathname: string, body: string) => {
    if (pathname === "/auth/token") {
      return tokens(String(JSON.parse(body).session));
    }
    return pathname.startsWith(PURGED_PATH)
      ? answer("GET /v1/purged/{account}", 200, { purged: deletedAccounts.has(pathname.slice(PURGED_PATH.length)) })
      : undefined;
  };

  const fetch: FetchFn = async (url, init) => {
    const { pathname, search } = new URL(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? init.body : "";
    const open = withoutSession(pathname, body);
    if (open !== undefined) {
      return open;
    }
    const route = `${method} ${pathname.startsWith("/v1/devices/") ? "/v1/devices/{device}" : pathname}`;
    const headers = new Headers(init.headers);
    const session = sessionOf(headers);
    if (session === undefined) {
      return answer(route, 401, { error: "unauthenticated" });
    }
    if (route === "POST /v1/bundle") {
      return postHead(route, session, decodeBase64url(JSON.parse(body).head) ?? new Uint8Array());
    }
    if (session.person.account === undefined) {
      return answer(route, 409, { error: "no_bundle" });
    }
    return serve(route, session.person, { method, target: `${pathname}${search}`, body }, headers.get("sylo-proof"));
  };

  return {
    fetch,
    answered,
    signIn: (email, identity) => {
      newcomers += people.has(email) ? 0 : 1;
      const person = people.get(email) ?? {
        id: `person-${newcomers}`,
        account: undefined,
        heads: [],
        wrap: undefined,
        registered: new Set<string>(),
        deletion: undefined,
      };
      people.set(email, person);
      signIns += 1;
      const secret = `session-${signIns}`;
      sessions.set(secret, { person, identity: identity ?? null });
      return { session: secret, user: person.id };
    },
    endSessions: (email) => endSessions(people.get(email)),
    purge: (email) => {
      const person = people.get(email);
      if (person === undefined) {
        throw new Error("nobody signed in with that email");
      }
      endSessions(person);
      people.delete(email);
      if (person.account !== undefined) {
        deletedAccounts.add(person.account);
      }
    },
    person: (email) => {
      const person = people.get(email);
      if (person === undefined) {
        throw new Error("nobody signed in with that email");
      }
      return person;
    },
  };
}
