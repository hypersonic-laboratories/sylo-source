import { createHash } from "node:crypto";
import { emailStartedSchema, signedInSchema, tokenSchema } from "@sylo/protocol/api/auth";
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, devSignInRequest, emailSignIn, json, newKeyPair, startBackend, TEST_ORIGIN, type TestBackend } from "../test/backend.ts";
import { MAX_ATTEMPTS, MAX_CODES_PER_DAY, sweepCodes } from "./email-codes.ts";
import { revokeSession, SESSION_IDLE_MS, SESSION_KEEP_MS, SESSION_MAX_MS, sweepSessions } from "./sessions.ts";
import { SESSION_TOKEN_LIFETIME_MS } from "./tokens.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function backendWith(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend(options);
  backends.push(backend);
  return backend;
}

// The line the sign-in email puts its code on.
const CODE_LINE = /\n([0-9]{6})\n/;
const nonce = (fill: number): Uint8Array => new Uint8Array(16).fill(fill);
const DAY_MS = 24 * 3_600_000;

/** An app request that needs only a valid token: the devices list, which a user with no account may read. */
function devices(backend: TestBackend, token: string) {
  return backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(token)] });
}

describe("dev sign-in", () => {
  it("signs a dev user in, the same user each time, with a session token for this environment and no account yet", async () => {
    const backend = await backendWith();
    const first = await devSignIn(backend);
    const second = await devSignIn(backend);
    expect(second.user).toBe(first.user);
    expect(second.session).not.toBe(first.session);
    const token = parseSessionToken(first.token);
    expect(token).toMatchObject({ ok: true, kid: "session-1", claims: { sub: first.user, env: "local", iat: backend.clock.now } });
    expect(token.ok && token.claims.acct).toBeUndefined();
    expect(first.expires).toBe(backend.clock.now + SESSION_TOKEN_LIFETIME_MS);
    expect((await devices(backend, first.token)).json).toEqual({ devices: [], logins: [] });
  });

  it("refuses an unknown dev user, a signature by another key, a stale time and a replayed nonce", async () => {
    const backend = await backendWith();
    expect((await backend.send(devSignInRequest(backend, "dev-nobody", nonce(1)))).json).toEqual({ error: "unauthenticated" });
    const forged = await backend.send(devSignInRequest(backend, "dev-test", nonce(2), { key: newKeyPair().privateKey }));
    expect([forged.status, forged.json]).toEqual([401, { error: "unauthenticated" }]);
    const stale = await backend.send(devSignInRequest(backend, "dev-test", nonce(3), { at: backend.clock.now - 60_001 }));
    expect(stale.json).toEqual({ error: "stale_request" });
    expect((await backend.send(devSignInRequest(backend, "dev-test", nonce(4), { at: backend.clock.now + 60_000 }))).status).toBe(200);
    expect((await backend.send(devSignInRequest(backend, "dev-test", nonce(5)))).status).toBe(200);
    expect((await backend.send(devSignInRequest(backend, "dev-test", nonce(5)))).json).toEqual({ error: "replayed_request" });
  });

  it("checks the signature over the environment, the name, the time, the nonce and the identity", async () => {
    const backend = await backendWith({ devNames: ["dev-a", "dev-b"] });
    const signed = devSignInRequest(backend, "dev-a", nonce(6));
    const body = JSON.parse(String(signed.body)) as Record<string, unknown>;
    const { identity: _identity, ...none } = body;
    const changes = [
      { name: "dev-b" },
      { at: backend.clock.now + 1 },
      { nonce: encodeBase64url(nonce(7)) },
      { identity: encodeBase64url(new Uint8Array(32).fill(9)) },
    ];
    for (const changed of changes) {
      const answer = await backend.send(json("POST", "/auth/dev", { ...body, ...changed }));
      expect(answer.json).toEqual({ error: "unauthenticated" });
    }
    expect((await backend.send(json("POST", "/auth/dev", none))).json).toEqual({ error: "unauthenticated" });
  });

  it("takes a sign-in signed for its own origin only, so a host the device was pointed at can't pass it on", async () => {
    const backend = await backendWith();
    const relayed = await backend.send(devSignInRequest(backend, "dev-test", nonce(11), { origin: "https://relay.example.com" }));
    expect([relayed.status, relayed.json]).toEqual([401, { error: "unauthenticated" }]);
    expect((await backend.send(devSignInRequest(backend, "dev-test", nonce(12), { origin: TEST_ORIGIN }))).status).toBe(200);
  });

  it("doesn't exist in production, even were dev sign-in keys set there", async () => {
    const backend = await backendWith({ deployment: "production" });
    const answer = await backend.send(devSignInRequest(backend, "dev-test", nonce(8)));
    expect([answer.status, answer.json]).toEqual([404, { error: "not_found" }]);
    // The config refuses DEV_SIGN_IN_KEYS in production; the route refuses production by itself too.
    const keyed = await backendWith({ deployment: "production", devKeysInProduction: true });
    expect((await keyed.send(devSignInRequest(keyed, "dev-test", nonce(13)))).json).toEqual({ error: "not_found" });
  });

  it("checks the signature over its own environment, on staging as locally", async () => {
    const backend = await backendWith({ deployment: "staging" });
    const local = devSignInRequest({ ...backend, deployment: "local" }, "dev-test", nonce(14));
    expect((await backend.send(local)).json).toEqual({ error: "unauthenticated" });
    expect((await backend.send(devSignInRequest(backend, "dev-test", nonce(15)))).status).toBe(200);
  });

  it("refuses bodies that aren't strict JSON of exactly its members, and long ones", async () => {
    const backend = await backendWith();
    const signed = JSON.parse(String(devSignInRequest(backend, "dev-test", nonce(9)).body)) as Record<string, unknown>;
    expect((await backend.send(json("POST", "/auth/dev", { ...signed, extra: 1 }))).json).toEqual({ error: "invalid_request" });
    // The same 16 bytes with a fill bit set in the last character: another spelling, which base64url refuses.
    // nonce(9) is CQkJ...CQ: its last character holds two bits and four fill bits, and R sets one of those.
    const sent = String(signed.nonce);
    expect(sent.endsWith("Q")).toBe(true);
    const filled = `${sent.slice(0, -1)}R`;
    expect((await backend.send(json("POST", "/auth/dev", { ...signed, nonce: filled }))).json).toEqual({ error: "invalid_request" });
    const repeated = `{"name":"dev-test","name":"dev-test","at":${backend.clock.now},"nonce":"${signed.nonce}","sig":"${signed.sig}"}`;
    expect((await backend.send({ method: "POST", target: "/auth/dev", body: repeated })).json).toEqual({ error: "malformed" });
    expect((await backend.send({ method: "POST", target: "/auth/dev", body: Uint8Array.of(0x7b, 0xff, 0x7d) })).json).toEqual({ error: "malformed" });
    const long = await backend.send({ method: "POST", target: "/auth/dev", body: `{"name":"${"a".repeat(1100)}"}` });
    expect([long.status, long.json]).toEqual([413, { error: "too_large" }]);
  });
});

describe("email sign-in", () => {
  // For the tests of the database's day for one address: the edition's own limits, raised past it, would otherwise stop an hour's asks first.
  const Raised = { codeSends: "raised" } as const;

  async function start(backend: TestBackend, email: string, acceptLanguage?: string) {
    const answer = await backend.send(json("POST", "/auth/email/start", { email }, acceptLanguage === undefined ? [] : [["accept-language", acceptLanguage]]));
    return { answer, challenge: answer.status === 200 ? emailStartedSchema.parse(answer.json).challenge : "" };
  }

  function codeIn(backend: TestBackend): string {
    const text = backend.emails.at(-1)?.text ?? "";
    return text.match(CODE_LINE)?.[1] ?? "";
  }

  it("makes one address's codes one at a time: a start waits while another holds the address's lock", async () => {
    const backend = await backendWith();
    const holder = await backend.pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["email-code:held@example.com"]);
      let answered = false;
      const started = start(backend, "held@example.com").then((result) => {
        answered = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(answered).toBe(false);
      await holder.query("COMMIT");
      expect((await started).answer.status).toBe(200);
    } finally {
      holder.release();
    }
  });

  it("sends a code to the address and signs its user in with it, once", async () => {
    const backend = await backendWith();
    const { challenge } = await start(backend, "Person@Example.com");
    expect(backend.emails).toHaveLength(1);
    expect(backend.emails[0]).toMatchObject({ to: "person@example.com", subject: "Your Sylo sign-in code" });
    // The challenge id goes to the client alone, in no email or subject.
    expect(JSON.stringify(backend.emails)).not.toContain(challenge);
    const signedIn = await backend.send(json("POST", "/auth/email/verify", { challenge, code: codeIn(backend) }));
    expect(signedIn.status).toBe(200);
    const again = await backend.send(json("POST", "/auth/email/verify", { challenge, code: codeIn(backend) }));
    expect(again.json).toEqual({ error: "code_expired" });
    const second = await start(backend, "person@example.com");
    const later = await backend.send(json("POST", "/auth/email/verify", { challenge: second.challenge, code: codeIn(backend) }));
    expect(signedInSchema.parse(later.json).user).toBe(signedInSchema.parse(signedIn.json).user);
  });

  it("writes the sign-in email in the language the request asks for, and in English for any other", async () => {
    const backend = await backendWith();
    const subjects: string[] = [];
    for (const header of ["ko-KR", "es-MX,es;q=0.9,en;q=0.8", "fr-CA,fr;q=0.9", "*", undefined]) {
      await start(backend, "person@example.com", header);
      subjects.push(backend.emails.at(-1)?.subject ?? "");
      expect(backend.emails.at(-1)?.text).toMatch(CODE_LINE);
    }
    expect(subjects).toEqual([
      "사일로 로그인 코드",
      "Tu código de acceso a Sylo",
      "Your Sylo sign-in code",
      "Your Sylo sign-in code",
      "Your Sylo sign-in code",
    ]);
  });

  it("sends an address that already has an account a new code, and answers its start exactly as a new address's", async () => {
    const backend = await backendWith();
    // What a start's answer shows an asker: its status, its members, and its headers but the clock's.
    const shape = (answer: Awaited<ReturnType<typeof start>>["answer"]) => ({
      status: answer.status,
      members: Object.keys(answer.json as object).sort(),
      headers: Object.entries(answer.headers)
        .filter(([name]) => name !== "date")
        .sort(([a], [b]) => a.localeCompare(b)),
    });
    const first = await start(backend, "known@example.com");
    const user = signedInSchema.parse(
      (await backend.send(json("POST", "/auth/email/verify", { challenge: first.challenge, code: codeIn(backend) }))).json,
    ).user;
    // Signed out on every device: a new device's start, for the address that has an account now, and one for an address that has none.
    const known = await start(backend, "known@example.com");
    expect(backend.emails).toHaveLength(2);
    expect(backend.emails[1]).toMatchObject({ to: "known@example.com", subject: "Your Sylo sign-in code" });
    const knownCode = codeIn(backend);
    const fresh = await start(backend, "fresh@example.com");
    expect(backend.emails).toHaveLength(3);
    expect(shape(known.answer)).toEqual(shape(fresh.answer));
    expect(shape(known.answer)).toEqual(shape(first.answer));
    const again = await backend.send(json("POST", "/auth/email/verify", { challenge: known.challenge, code: knownCode }));
    expect(signedInSchema.parse(again.json).user).toBe(user);
  });

  it("takes a few wrong codes, then needs a new one", async () => {
    const backend = await backendWith();
    const { challenge } = await start(backend, "guess@example.com");
    const right = codeIn(backend);
    const wrong = right === "000000" ? "000001" : "000000";
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const answer = await backend.send(json("POST", "/auth/email/verify", { challenge, code: wrong }));
      expect([answer.status, answer.json]).toEqual([401, { error: "wrong_code" }]);
    }
    expect((await backend.send(json("POST", "/auth/email/verify", { challenge, code: right }))).json).toEqual({ error: "code_expired" });
  });

  it.each(["local", "staging", "production"] as const)(
    "on %s makes and takes only 6 digits: a standalone server's letter code is refused as a body of another shape, and no try is counted",
    async (deployment) => {
      const backend = await backendWith({ deployment });
      const { challenge } = await start(backend, "letters@example.com");
      const right = codeIn(backend);
      expect(right).toMatch(/^[0-9]{6}$/);
      for (const code of ["BCDFGHJK", "BCDF-GHJK", "bcdfghjk", "BCDFGHJKMN", "BCDFGH"]) {
        const answer = await backend.send(json("POST", "/auth/email/verify", { challenge, code }));
        expect([answer.status, answer.json], code).toEqual([400, { error: "invalid_request" }]);
      }
      expect((await backend.send(json("POST", "/auth/email/verify", { challenge, code: right }))).status).toBe(200);
    },
  );

  it("lets a code expire after ten minutes", async () => {
    const backend = await backendWith();
    const { challenge } = await start(backend, "late@example.com");
    backend.clock.now += 10 * 60_000;
    expect((await backend.send(json("POST", "/auth/email/verify", { challenge, code: codeIn(backend) }))).json).toEqual({ error: "code_expired" });
  });

  it("sends an address a limited number of codes a day, counted together when asked for at once", async () => {
    const backend = await backendWith(Raised);
    const answers = await Promise.all(Array.from({ length: MAX_CODES_PER_DAY + 3 }, () => start(backend, "busy@example.com")));
    expect(answers.filter(({ answer }) => answer.status === 200)).toHaveLength(MAX_CODES_PER_DAY);
    expect(answers.filter(({ answer }) => answer.json?.error === "rate_limited")).toHaveLength(3);
    expect((await start(backend, "other@example.com")).answer.status).toBe(200);
    backend.clock.now += 86_400_001;
    expect((await start(backend, "busy@example.com")).answer.status).toBe(200);
  });

  it("counts every code it sent toward the day, used or burned: five wrong guesses each time stop at the tenth start", async () => {
    const backend = await backendWith(Raised);
    let started = 0;
    for (let round = 0; round < MAX_CODES_PER_DAY + 5; round++) {
      const { answer, challenge } = await start(backend, "brute@example.com");
      if (answer.status !== 200) {
        expect(answer.json).toEqual({ error: "rate_limited" });
        continue;
      }
      started++;
      const right = codeIn(backend);
      for (let guess = 1; guess <= MAX_ATTEMPTS; guess++) {
        const wrong = String((Number(right) + guess) % 1_000_000).padStart(6, "0");
        expect((await backend.send(json("POST", "/auth/email/verify", { challenge, code: wrong }))).json).toEqual({ error: "wrong_code" });
      }
    }
    expect(started).toBe(MAX_CODES_PER_DAY);
    const { rows } = await backend.pool.query("SELECT state, count(*)::int AS n FROM api.email_codes GROUP BY state");
    expect(rows).toEqual([{ state: "burned", n: MAX_CODES_PER_DAY }]);
  });

  it("counts a code used to sign in, and none whose email the sending service refused", async () => {
    const backend = await backendWith(Raised);
    backend.sending.outcome = "refused";
    for (let round = 0; round < MAX_CODES_PER_DAY + 2; round++) {
      expect((await start(backend, "flaky@example.com")).answer.json).toEqual({ error: "email_failed" });
    }
    backend.sending.outcome = "sent";
    const first = await start(backend, "flaky@example.com");
    expect((await backend.send(json("POST", "/auth/email/verify", { challenge: first.challenge, code: codeIn(backend) }))).status).toBe(200);
    for (let round = 1; round < MAX_CODES_PER_DAY; round++) {
      expect((await start(backend, "flaky@example.com")).answer.status).toBe(200);
    }
    expect((await start(backend, "flaky@example.com")).answer.json).toEqual({ error: "rate_limited" });
  });

  it("counts a code whose send ended unknown, as one that may have gone out, and takes no code for it", async () => {
    const backend = await backendWith(Raised);
    backend.sending.outcome = "unknown";
    for (let round = 0; round < MAX_CODES_PER_DAY; round++) {
      expect((await start(backend, "slow@example.com")).answer.json).toEqual({ error: "email_failed" });
    }
    backend.sending.outcome = "sent";
    expect((await start(backend, "slow@example.com")).answer.json).toEqual({ error: "rate_limited" });
    const { rows } = await backend.pool.query("SELECT state, count(*)::int AS n FROM api.email_codes GROUP BY state");
    expect(rows).toEqual([{ state: "burned", n: MAX_CODES_PER_DAY }]);
  });

  it("keeps neither the challenge id nor the code: the table gives a reader nothing to search", async () => {
    const backend = await backendWith();
    const { challenge } = await start(backend, "leak@example.com");
    const code = codeIn(backend);
    const challengeBytes = Buffer.from(challenge, "base64url");
    const { rows } = await backend.pool.query("SELECT id, code_hash FROM api.email_codes");
    const row = rows[0] as { id: Buffer; code_hash: Buffer };
    expect(row.id).toEqual(createHash("sha256").update(challengeBytes).digest());
    // The guess the table alone allows: the row's own id in place of the challenge id, which finds no code, the right one included.
    expect(createHash("sha256").update(row.id).update(code, "ascii").digest().equals(row.code_hash)).toBe(false);
    for (const value of [row.id, row.code_hash]) {
      expect(value.includes(challengeBytes)).toBe(false);
    }
  });

  it("sweeps codes a day old, and none younger", async () => {
    const backend = await backendWith();
    const old = await start(backend, "old@example.com");
    backend.clock.now += 86_400_000 - 1;
    const fresh = await start(backend, "fresh@example.com");
    const freshCode = codeIn(backend);
    expect(await sweepCodes(backend.pool, backend.clock.now)).toBe(0);
    backend.clock.now += 2;
    expect(await sweepCodes(backend.pool, backend.clock.now)).toBe(1);
    expect((await backend.send(json("POST", "/auth/email/verify", { challenge: fresh.challenge, code: freshCode }))).status).toBe(200);
    expect(old.challenge).not.toBe(fresh.challenge);
  });

  it("refuses addresses it can't take as one spelling", async () => {
    const backend = await backendWith();
    for (const email of [
      "no-at.example.com",
      "a@b",
      "a b@example.com",
      "é@example.com",
      "a@example.com.",
      `${"a".repeat(65)}@example.com`,
      `${"a.".repeat(32)}a@example.com`,
      "a@-x.example.com",
    ]) {
      expect((await start(backend, email)).answer.json).toEqual({ error: "invalid_request" });
    }
    expect(backend.emails).toHaveLength(0);
    // A local part of 64 characters, dots and all, is the longest taken.
    expect((await start(backend, `${"a.".repeat(31)}aa@example.com`)).answer.status).toBe(200);
  });

  it("counts every start for an address when 30 come at once: ten get a code", async () => {
    const backend = await backendWith(Raised);
    const answers = await Promise.all(Array.from({ length: 30 }, () => start(backend, "burst@example.com")));
    expect(answers.filter(({ answer }) => answer.status === 200)).toHaveLength(MAX_CODES_PER_DAY);
  });

  it("judges each of a dozen guesses at once against the same count, and one right code, sent eight times at once, signs in once", async () => {
    const backend = await backendWith();
    const { challenge } = await start(backend, "guess@example.com");
    const right = codeIn(backend);
    const wrong = Array.from({ length: 12 }, (_, index) => String((Number(right) + 1 + index) % 1_000_000).padStart(6, "0"));
    const guesses = await Promise.all(wrong.map((guess) => backend.send(json("POST", "/auth/email/verify", { challenge, code: guess }))));
    expect(guesses.filter((answer) => answer.json?.error === "wrong_code")).toHaveLength(MAX_ATTEMPTS);
    const second = await start(backend, "twice@example.com");
    const code = codeIn(backend);
    const sessions = await Promise.all(
      Array.from({ length: 8 }, () => backend.send(json("POST", "/auth/email/verify", { challenge: second.challenge, code }))),
    );
    expect(sessions.filter((answer) => answer.status === 200)).toHaveLength(1);
  });

  it("is off without an email key, and says when sending failed", async () => {
    const off = await backendWith({ email: false });
    expect((await start(off, "a@example.com")).answer).toMatchObject({ status: 503, json: { error: "email_unavailable" } });
    const failing = await backendWith({ emailOutcome: "refused" });
    expect((await start(failing, "a@example.com")).answer).toMatchObject({ status: 502, json: { error: "email_failed" } });
  });

  it("logs a content-free line for each request, and no address, code, secret or token", async () => {
    const backend = await backendWith();
    const { challenge } = await start(backend, "quiet@example.com");
    const code = codeIn(backend);
    await backend.send(json("POST", "/auth/email/verify", { challenge, code: code === "000000" ? "000001" : "000000" }));
    const signedIn = signedInSchema.parse((await backend.send(json("POST", "/auth/email/verify", { challenge, code }))).json);
    const lines = backend.logged.filter((line) => line.event === "auth.request").map(({ fields }) => ({ ...fields, ms: typeof fields.ms }));
    expect(lines).toEqual([
      { route: "/auth/email/start", status: 200, code: undefined, ms: "number" },
      { route: "/auth/email/verify", status: 401, code: "wrong_code", ms: "number" },
      { route: "/auth/email/verify", status: 200, code: undefined, ms: "number" },
    ]);
    const logs = JSON.stringify(backend.logged);
    for (const secret of ["quiet@example.com", code, challenge, signedIn.session, signedIn.token]) {
      expect(logs).not.toContain(secret);
    }
  });
});

function renew(backend: TestBackend, session: string) {
  return backend.send(json("POST", "/auth/token", { session }));
}

describe("sign-in code sending limits", () => {
  it("sends a person their code as before when nothing is near a limit", async () => {
    const backend = await backendWith();
    const signedIn = await emailSignIn(backend, "person@mail.example");
    expect(signedIn.user).toBeTruthy();
  });
});

describe("sessions and session tokens", () => {
  it("renews a token from the session, and each renewal moves the session's end to 30 days after it", async () => {
    const backend = await backendWith();
    const signedIn = await devSignIn(backend);
    backend.clock.now += SESSION_TOKEN_LIFETIME_MS;
    expect((await devices(backend, signedIn.token)).json).toEqual({ error: "unauthenticated" });
    const renewed = tokenSchema.parse((await renew(backend, signedIn.session)).json);
    expect((await devices(backend, renewed.backendToken)).status).toBe(200);
    // Past the sign-in's first 30 days, alive because each renewal came within 30 days of the one before.
    for (let renewal = 0; renewal < 3; renewal++) {
      backend.clock.now += SESSION_IDLE_MS - 1;
      expect((await renew(backend, signedIn.session)).status).toBe(200);
    }
    const { rows } = await backend.pool.query("SELECT used, expires FROM api.sessions");
    expect(rows).toEqual([{ used: backend.clock.now, expires: backend.clock.now + SESSION_IDLE_MS }]);
  });

  it("ends a session exactly 30 days after its last renewal, and not a millisecond sooner", async () => {
    const backend = await backendWith();
    const signedIn = await devSignIn(backend);
    const thirtyDays = 30 * 24 * 3_600_000;
    backend.clock.now += thirtyDays - 1;
    expect((await renew(backend, signedIn.session)).status).toBe(200);
    backend.clock.now += thirtyDays;
    expect((await renew(backend, signedIn.session)).json).toEqual({ error: "unauthenticated" });
  });

  it("ends a session left 30 days without a renewal", async () => {
    const backend = await backendWith();
    const signedIn = await devSignIn(backend);
    backend.clock.now += 10 * DAY_MS;
    expect((await renew(backend, signedIn.session)).status).toBe(200);
    backend.clock.now += SESSION_IDLE_MS - 1;
    const last = tokenSchema.parse((await renew(backend, signedIn.session)).json);
    expect(last.expires).toBe(backend.clock.now + SESSION_TOKEN_LIFETIME_MS);
    backend.clock.now += SESSION_IDLE_MS;
    expect((await renew(backend, signedIn.session)).json).toEqual({ error: "unauthenticated" });
    expect((await devices(backend, last.backendToken)).json).toEqual({ error: "unauthenticated" });
  });

  it("ends a session a year after its sign-in however often it's renewed, and no token outlives it", async () => {
    const backend = await backendWith();
    const signedIn = await devSignIn(backend);
    const ends = backend.clock.now + SESSION_MAX_MS;
    for (let day = 1; day < 365; day++) {
      backend.clock.now += DAY_MS;
      expect((await renew(backend, signedIn.session)).status).toBe(200);
    }
    backend.clock.now = ends - 60_000;
    const last = tokenSchema.parse((await renew(backend, signedIn.session)).json);
    expect(last.expires).toBe(ends);
    backend.clock.now = ends;
    expect((await renew(backend, signedIn.session)).json).toEqual({ error: "unauthenticated" });
    expect((await devices(backend, last.backendToken)).json).toEqual({ error: "unauthenticated" });
  });

  it("never brings back a session signed out while a renewal raced it", async () => {
    const backend = await backendWith();
    for (let round = 0; round < 20; round++) {
      const signedIn = await devSignIn(backend);
      const [renewed] = await Promise.all([renew(backend, signedIn.session), backend.send(json("POST", "/auth/sign-out", { session: signedIn.session }))]);
      expect((await renew(backend, signedIn.session)).json).toEqual({ error: "unauthenticated" });
      const raced = tokenSchema.safeParse(renewed.json);
      if (raced.success) {
        expect((await devices(backend, raced.data.backendToken)).json).toEqual({ error: "unauthenticated" });
      }
    }
    const { rows } = await backend.pool.query("SELECT count(*)::int AS live FROM api.sessions WHERE revoked IS NULL");
    expect(rows[0]).toEqual({ live: 0 });
  });

  it("issues a backend token and an edge token, with one end, and takes only the backend one", async () => {
    const backend = await backendWith();
    const signedIn = await devSignIn(backend);
    const backendClaims = parseSessionToken(signedIn.token);
    const edgeClaims = parseSessionToken(signedIn.edgeToken);
    expect(backendClaims.ok && backendClaims.claims).toMatchObject({ aud: "backend", dev: true, exp: signedIn.expires });
    expect(edgeClaims.ok && edgeClaims.claims).toMatchObject({ aud: "edge", dev: true, exp: signedIn.expires });
    expect((await devices(backend, signedIn.token)).status).toBe(200);
    expect((await devices(backend, signedIn.edgeToken)).json).toEqual({ error: "unauthenticated" });
    const renewed = tokenSchema.parse((await renew(backend, signedIn.session)).json);
    expect((await devices(backend, renewed.edgeToken)).json).toEqual({ error: "unauthenticated" });
    const email = await emailSignIn(backend, "person@example.com");
    const emailClaims = parseSessionToken(email.edgeToken);
    expect(emailClaims.ok && emailClaims.claims.dev).toBeUndefined();
  });

  it("signs out: the session's tokens stop at once, and signing out again answers the same", async () => {
    const backend = await backendWith();
    const signedIn = await devSignIn(backend);
    const other = await devSignIn(backend);
    expect((await backend.send(json("POST", "/auth/sign-out", { session: signedIn.session }))).json).toEqual({});
    expect((await backend.send(json("POST", "/auth/sign-out", { session: signedIn.session }))).json).toEqual({});
    expect((await devices(backend, signedIn.token)).json).toEqual({ error: "unauthenticated" });
    expect((await backend.send(json("POST", "/auth/token", { session: signedIn.session }))).json).toEqual({ error: "unauthenticated" });
    expect((await devices(backend, other.token)).status).toBe(200);
  });

  it("forgets a session a day after it ended or was signed out, and not a millisecond sooner; live ones keep working", async () => {
    const backend = await backendWith();
    const left = await devSignIn(backend);
    const signedOut = await devSignIn(backend);
    const kept = await devSignIn(backend);
    const start = backend.clock.now;
    expect((await backend.send(json("POST", "/auth/sign-out", { session: signedOut.session }))).json).toEqual({});
    const sweep = () => sweepSessions(backend.pool, backend.clock.now);

    backend.clock.now = start + SESSION_KEEP_MS;
    expect(await sweep()).toBe(0);
    backend.clock.now += 1;
    expect(await sweep()).toBe(1);
    backend.clock.now = start + SESSION_IDLE_MS - 1;
    expect((await renew(backend, kept.session)).status).toBe(200);

    backend.clock.now = start + SESSION_IDLE_MS + SESSION_KEEP_MS;
    expect(await sweep()).toBe(0);
    backend.clock.now += 1;
    expect(await sweep()).toBe(1);
    const { rows } = await backend.pool.query("SELECT count(*)::int AS kept FROM api.sessions");
    expect(rows[0]).toEqual({ kept: 1 });
    const renewed = tokenSchema.parse((await renew(backend, kept.session)).json);
    expect((await devices(backend, renewed.backendToken)).status).toBe(200);
    for (const gone of [left, signedOut]) {
      expect((await renew(backend, gone.session)).json).toEqual({ error: "unauthenticated" });
      expect(await revokeSession(backend.pool, decodeBase64url(gone.session) ?? new Uint8Array(), backend.clock.now)).toBe(false);
    }
    expect(await revokeSession(backend.pool, decodeBase64url(kept.session) ?? new Uint8Array(), backend.clock.now)).toBe(true);
  });

  it("refuses an unknown session", async () => {
    const backend = await backendWith();
    const answer = await backend.send(json("POST", "/auth/token", { session: encodeBase64url(new Uint8Array(32)) }));
    expect([answer.status, answer.json]).toEqual([401, { error: "unauthenticated" }]);
  });

  it("caches no answer that carries a secret", async () => {
    const backend = await backendWith();
    const answer = await backend.send(devSignInRequest(backend, "dev-test", nonce(10)));
    expect(answer.headers["cache-control"]).toBe("no-store");
  });
});
