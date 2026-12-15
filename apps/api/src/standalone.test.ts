// A standalone backend (backend API spec, rule 228): a server a person runs by themselves, which checks under production unless told staging,
// names `standalone` in its tokens, takes none of the leniencies local and staging have, and lets in only the addresses it lists.
import { emailStartedSchema, signedInSchema } from "@sylo/protocol/api/auth";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { newCode } from "./auth/email-codes.ts";
import { createSession } from "./auth/sessions.ts";
import { userForEmail } from "./auth/users.ts";
import { DEPLOYMENTS, ENVIRONMENTS } from "./config.ts";
import { CODE_MINUTES } from "./mail/templates.ts";
import { bearer, devSignInRequest, emailSignIn, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "./test/backend.ts";
import { FAKE_IDENTITY } from "./test/fake-core.ts";
import { appWrite, deviceId, enroll, freshNonce, serviceRequest } from "./test/fake-requests.ts";
import { quotaLeft, storageBoundOf, storageUsed } from "./v1/usage.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const PHONE = deviceId(1);

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ deployment: "standalone", ...options });
  backends.push(backend);
  return backend;
}

function claimsOf(token: string): Record<string, unknown> {
  const [, claims = ""] = token.split(".");
  return JSON.parse(Buffer.from(claims, "base64url").toString()) as Record<string, unknown>;
}

/** The user's account, set underneath the routes, for a service request to name. */
async function withAccount(backend: TestBackend, user: SignedIn): Promise<Uint8Array> {
  const account = crypto.getRandomValues(new Uint8Array(32));
  await backend.pool.query("UPDATE api.users SET account = $2 WHERE id = $1", [user.user, account]);
  return account;
}

describe("a standalone backend", () => {
  it("checks under production unless told staging, and names standalone in its tokens, a renewal's too", async () => {
    const backend = await started();
    expect(backend.environment).toBe("production");
    const user = await emailSignIn(backend, "ana@example.com");
    expect(claimsOf(user.token)).toMatchObject({ aud: "backend", env: "standalone" });
    expect(claimsOf(user.edgeToken)).toMatchObject({ aud: "edge", env: "standalone" });
    const renewed = await backend.send(json("POST", "/auth/token", { session: user.session }));
    expect(claimsOf(String(renewed.json?.edgeToken))).toMatchObject({ env: "standalone" });
  });

  it.each(["production", "staging"] as const)(
    "checking under %s, takes a request proof made under it and refuses one made under another",
    async (environment) => {
      const backend = await started({ environment });
      const user = await emailSignIn(backend, "ana@example.com");
      await enroll(backend, user, [PHONE]);
      const put = json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" });
      for (const other of ENVIRONMENTS.filter((name) => name !== environment)) {
        const elsewhere = await backend.send(appWrite({ ...backend, environment: other }, user.token, PHONE, put));
        expect(elsewhere.json, other).toEqual({ error: "proof_refused", detail: "wrong_request" });
      }
      expect((await backend.send(appWrite(backend, user.token, PHONE, put))).status).toBe(200);
    },
  );

  it("answers dev sign-in as a route it doesn't have, even holding dev keys", async () => {
    const backend = await started({ devKeysInProduction: true });
    const answer = await backend.send(devSignInRequest(backend, "dev-test", freshNonce()));
    expect([answer.status, answer.json]).toEqual([404, { error: "not_found" }]);
  });

  it("refuses a test limit and where documents are held, as production does", async () => {
    const backend = await started();
    const account = await withAccount(backend, await emailSignIn(backend, "ana@example.com"));
    const put = (body: Record<string, unknown>) =>
      backend.send(serviceRequest(backend, { method: "PUT", target: "/v1/usage/room", account, body: JSON.stringify(body) }));
    expect((await put({ extra: 0, test_limit: 10_000_000 })).json).toEqual({ error: "caller_not_allowed" });
    expect((await put({ extra: 0, docs: "blobs" })).json).toEqual({ error: "caller_not_allowed" });
  });
});

describe("who may sign in to a standalone backend", () => {
  const challengeOf = (answer: RawAnswer) => emailStartedSchema.parse(answer.json).challenge;
  // From `source` in the header a front door writes, which the test backends read; from the connection without one.
  const start = (backend: TestBackend, email: string, source?: string) =>
    backend.send(json("POST", "/auth/email/start", { email }, source === undefined ? [] : [["x-real-ip", source]]));
  const verify = (backend: TestBackend, challenge: string, code: string) => backend.send(json("POST", "/auth/email/verify", { challenge, code }));
  const codeRows = async (backend: TestBackend) => (await backend.pool.query("SELECT count(*)::int AS n FROM api.email_codes")).rows[0]?.n;
  const usersNamed = async (backend: TestBackend, email: string) =>
    (await backend.pool.query("SELECT count(*)::int AS n FROM api.users WHERE email = $1", [email])).rows[0]?.n;

  it("signs a listed address in, in any case it is typed", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    expect((await emailSignIn(backend, "Ana@Example.com")).user).toMatch(/./);
  });

  it("answers an unlisted address as a listed one, keeping, sending and counting nothing for it, and logs one line naming nobody", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    const listed = await start(backend, "ana@example.com");
    const sent = backend.emails.length;
    const rows = await codeRows(backend);
    const before = backend.logged.length;
    const unlisted = await start(backend, "cat@example.com");
    expect([unlisted.status, Object.keys(unlisted.json ?? {})]).toEqual([listed.status, Object.keys(listed.json ?? {})]);
    expect(decodeBase64url(challengeOf(unlisted))).toHaveLength(16);
    expect([backend.emails.length, await codeRows(backend)]).toEqual([sent, rows]);
    const lines = backend.logged.slice(before);
    expect(lines.filter((line) => line.event === "auth.unlisted")).toEqual([{ event: "auth.unlisted", fields: { at: "start" } }]);
    expect(JSON.stringify(backend.logged)).not.toContain("cat@");
  });

  it("counts an unlisted address's ask against its source alone: a source probing addresses meets its limit as it would with listed ones", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    // The open edition takes four codes an hour from one source.
    for (const email of ["cat@example.com", "dan@example.com", "eve@example.com", "fay@example.com"]) {
      expect((await start(backend, email, "192.0.2.1")).status, email).toBe(200);
    }
    const unlisted = await start(backend, "gus@example.com", "192.0.2.1");
    const listed = await start(backend, "ana@example.com", "192.0.2.1");
    expect(unlisted.json).toEqual({ error: "rate_limited" });
    expect([listed.status, listed.json, listed.headers["retry-after"]]).toEqual([unlisted.status, unlisted.json, unlisted.headers["retry-after"]]);
    // The address itself is never counted, past its own limits too, and nothing was kept for any of them.
    for (let ask = 0; ask < 12; ask += 1) {
      expect((await start(backend, "cat@example.com", `192.0.2.${10 + ask}`)).status).toBe(200);
    }
    expect(await codeRows(backend)).toBe(0);
  });

  it("counts by the connection where no front door's header is named, as a standalone server's start reads it unset", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"], clientAddress: {} });
    for (const source of ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"]) {
      expect((await start(backend, "cat@example.com", source)).status).toBe(200);
    }
    // A header nobody overwrites is the asker's to choose, so a new one each time is still the one connection.
    expect((await start(backend, "ana@example.com", "192.0.2.5")).json).toEqual({ error: "rate_limited" });
  });

  it("refuses a code for an unlisted address's challenge as a wrong code, until the code's time is up", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    const listed = challengeOf(await start(backend, "ana@example.com"));
    const unlisted = challengeOf(await start(backend, "cat@example.com"));
    const answered = async (challenge: string, code: string) => {
      const answer = await verify(backend, challenge, code);
      return [answer.status, answer.json];
    };
    const wrong = await answered(listed, "000000");
    expect(wrong).toEqual([401, { error: "wrong_code" }]);
    expect([await answered(unlisted, "000000"), await answered(unlisted, "123456")]).toEqual([wrong, wrong]);
    backend.clock.now += CODE_MINUTES * 60_000 + 60_000;
    const expired = await answered(listed, "000000");
    expect(expired[1]).toEqual({ error: "code_expired" });
    expect(await answered(unlisted, "000000")).toEqual(expired);
    expect(await usersNamed(backend, "cat@example.com")).toBe(0);
  });

  it("refuses the right code for an address taken off the list after its start, as a wrong one, and makes no user", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    // Made while the address was listed, before a restart with a list that leaves it out.
    const made = await newCode(backend.pool, "dan@example.com", backend.clock.now);
    if (typeof made === "string") {
      throw new Error(made);
    }
    const answer = await verify(backend, encodeBase64url(made.challenge), made.code);
    expect([answer.status, answer.json]).toEqual([401, { error: "wrong_code" }]);
    expect(await usersNamed(backend, "dan@example.com")).toBe(0);
    expect(backend.logged.filter((line) => line.event === "auth.unlisted")).toEqual([{ event: "auth.unlisted", fields: { at: "verify" } }]);
  });

  it("ends, at its next renewal, a session whose user's address is no longer listed, and renews a listed one's", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    const ana = await emailSignIn(backend, "ana@example.com");
    // A user of an address taken off the list since: signed in while it was listed.
    const dan = await userForEmail(backend.pool, "dan@example.com", backend.clock.now);
    const { secret } = await createSession(backend.pool, { user: dan, method: "email", identity: null }, backend.clock.now);
    const renew = (session: string) => backend.send(json("POST", "/auth/token", { session }));
    expect((await renew(encodeBase64url(secret))).json).toEqual({ error: "unauthenticated" });
    const ended = await backend.pool.query("SELECT revoked FROM api.sessions WHERE user_id = $1", [dan.id]);
    expect(ended.rows[0]?.revoked).toBe(backend.clock.now);
    expect((await renew(encodeBase64url(secret))).json).toEqual({ error: "unauthenticated" });
    expect(backend.logged.filter((line) => line.event === "auth.unlisted")).toEqual([{ event: "auth.unlisted", fields: { at: "renewal" } }]);
    expect((await renew(ana.session)).status).toBe(200);
  });
});

describe("a standalone backend with no sender", () => {
  const Line = /^Sylo sign-in code for ana@example\.com: ([0-9]{6}) \(it works once, for 10 minutes\)\n$/;

  /** Signs in with the code the backend printed, as the server's owner reads it from the output. */
  async function printedSignIn(backend: TestBackend): Promise<{ readonly user: SignedIn; readonly code: string }> {
    const { challenge } = emailStartedSchema.parse((await backend.send(json("POST", "/auth/email/start", { email: "ana@example.com" }))).json);
    const code = backend.printed.at(-1)?.match(Line)?.[1] ?? "";
    const answer = await backend.send(json("POST", "/auth/email/verify", { challenge, code, identity: encodeBase64url(FAKE_IDENTITY) }));
    const parsed = signedInSchema.parse(answer.json);
    return { user: { session: parsed.session, token: parsed.backendToken, edgeToken: parsed.edgeToken, expires: parsed.expires, user: parsed.user }, code };
  }

  it("prints a listed address's code as one plain line outside the log, and that code signs in", async () => {
    const backend = await started({ email: false });
    const { code } = await printedSignIn(backend);
    expect(backend.printed).toHaveLength(1);
    expect(backend.printed[0]).toMatch(Line);
    expect(backend.emails).toEqual([]);
    const values = backend.logged.flatMap(({ fields }) => Object.values(fields).map(String));
    expect(values.filter((value) => value === code || value.includes("ana@"))).toEqual([]);
  });

  it("prints nothing for an unlisted address, which is answered as a listed one", async () => {
    const backend = await started({ email: false });
    const answer = await backend.send(json("POST", "/auth/email/start", { email: "cat@example.com" }));
    expect([answer.status, Object.keys(answer.json ?? {})]).toEqual([200, ["challenge"]]);
    expect(backend.printed).toEqual([]);
  });

  it("sends no other email, and prints only codes: the welcome a new account queues goes nowhere", async () => {
    const backend = await started({ email: false });
    const { user } = await printedSignIn(backend);
    await enroll(backend, user, [PHONE]);
    expect(await backend.notices()).toBe(0);
    expect([backend.printed.length, backend.emails]).toEqual([1, []]);
  });

  it.each(["local", "staging", "production"] as const)(
    "is a sign-in %s never has: with no sender it answers email_unavailable and prints nothing",
    async (deployment) => {
      const backend = await started({ deployment, email: false });
      const start = await backend.send(json("POST", "/auth/email/start", { email: "ana@example.com" }));
      const verify = await backend.send(json("POST", "/auth/email/verify", { challenge: encodeBase64url(new Uint8Array(16)), code: "123456" }));
      expect([start.json, verify.json]).toEqual([{ error: "email_unavailable" }, { error: "email_unavailable" }]);
      expect(backend.printed).toEqual([]);
    },
  );
});

describe("a standalone backend's storage", () => {
  it("is bounded by the plan where lenient deployments may take a test limit, and by no plan on a standalone server", () => {
    expect(DEPLOYMENTS.map((deployment) => [deployment, storageBoundOf(deployment)])).toEqual([
      ["local", "plan_or_test"],
      ["staging", "plan_or_test"],
      ["production", "plan"],
      ["standalone", "disk"],
    ]);
  });

  it("names no plan's limit and keeps nothing back, ignores a stored test limit, and still has room past the Free plan's 5 GB", async () => {
    const backend = await started();
    const user = await emailSignIn(backend, "ana@example.com");
    await enroll(backend, user, [PHONE]);
    await backend.pool.query("UPDATE api.users SET storage_test_limit = $2 WHERE id = $1", [user.user, 10_000_000]);
    // Six gigabytes held, as a blob row set underneath the routes.
    await backend.pool.query(
      "INSERT INTO api.blobs (user_id, id, scope, digest, first_size, first_at, payload, header, kid, object, payload_start, at) " +
        "VALUES ($1, 'filler', 'conversation', $2, 1, 0, $3, $4, $2, 'filler', 1, 0)",
      [user.user, Buffer.alloc(32, 1), 6_000_000_000, Buffer.from([1])],
    );
    const usage = await backend.send({ method: "GET", target: "/v1/usage", headers: [bearer(user.token)] });
    expect(usage.json).toMatchObject({ limit: Number.MAX_SAFE_INTEGER, reserve: 0 });
    expect(Number(usage.json?.used)).toBeGreaterThan(6_000_000_000);
    expect(quotaLeft(await storageUsed(backend.pool, user.user, "disk"))).toBeGreaterThan(0);
    expect(quotaLeft(await storageUsed(backend.pool, user.user, "plan"))).toBeLessThan(0);
    const account = (await backend.pool.query("SELECT account FROM api.users WHERE id = $1", [user.user])).rows[0]?.account as Uint8Array;
    const room = await backend.send(serviceRequest(backend, { method: "PUT", target: "/v1/usage/room", account, body: JSON.stringify({ extra: 3 }) }));
    expect(room.json).toEqual({ extra: 3, limit: Number.MAX_SAFE_INTEGER, reserve: 0 });
  });
});
