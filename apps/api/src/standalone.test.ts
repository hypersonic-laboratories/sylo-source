// A standalone backend (backend API spec, rule 228): a server a person runs by themselves, which checks under production unless told staging,
// names `standalone` in its tokens, takes none of the leniencies local and staging have, and lets in only the addresses it lists.

import { createSecretKey, randomBytes } from "node:crypto";
import { emailStartedSchema, LETTER_CODE_ALPHABET, LETTER_CODE_LENGTH, signedInSchema } from "@sylo/protocol/api/auth";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { SignInList } from "./auth/allowlist.ts";
import { newCode } from "./auth/email-codes.ts";
import { createSession, type SessionStart } from "./auth/sessions.ts";
import { userForDevName, userForEmail } from "./auth/users.ts";
import { DEPLOYMENTS, ENVIRONMENTS } from "./config.ts";
import { CODE_MINUTES } from "./mail/templates.ts";
import { bearer, devSignInRequest, emailedCode, emailSignIn, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "./test/backend.ts";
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

  it("answers an unlisted address as a listed one, keeping and sending nothing for it, and logs one line naming nobody", async () => {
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

  it("counts an unlisted address's ask against its source and itself, as a listed one's, and keeps nothing for it", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    // The open edition takes four codes an hour from one source.
    for (const email of ["cat@example.com", "dan@example.com", "eve@example.com", "fay@example.com"]) {
      expect((await start(backend, email, "192.0.2.1")).status, email).toBe(200);
    }
    const unlisted = await start(backend, "gus@example.com", "192.0.2.1");
    const listed = await start(backend, "ana@example.com", "192.0.2.1");
    expect(unlisted.json).toEqual({ error: "rate_limited" });
    expect([listed.status, listed.json, listed.headers["retry-after"]]).toEqual([unlisted.status, unlisted.json, unlisted.headers["retry-after"]]);
    // Five an hour for the address itself, from any sources: cat's first came from 192.0.2.1 above.
    for (let ask = 0; ask < 4; ask += 1) {
      expect((await start(backend, "cat@example.com", `192.0.2.${10 + ask}`)).status).toBe(200);
    }
    expect((await start(backend, "cat@example.com", "192.0.2.20")).json).toEqual({ error: "rate_limited" });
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
    const wrong = await answered(listed, "BBBBBBBB");
    expect(wrong).toEqual([401, { error: "wrong_code" }]);
    expect([await answered(unlisted, "BBBBBBBB"), await answered(unlisted, "CDFGHJKM")]).toEqual([wrong, wrong]);
    backend.clock.now += CODE_MINUTES * 60_000 + 60_000;
    const expired = await answered(listed, "BBBBBBBB");
    expect(expired[1]).toEqual({ error: "code_expired" });
    expect(await answered(unlisted, "BBBBBBBB")).toEqual(expired);
    expect(await usersNamed(backend, "cat@example.com")).toBe(0);
  });

  it("makes only codes of letters from its alphabet, shown in two groups of four, which sign in sent without the hyphen", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    const shown: string[] = [];
    let challenge = "";
    for (let ask = 0; ask < 4; ask += 1) {
      challenge = challengeOf(await start(backend, "ana@example.com", `192.0.2.${ask}`));
      shown.push((backend.emails.at(-1)?.text ?? "").match(/\n([A-Z]{4}-[A-Z]{4})\n/)?.[1] ?? "none");
    }
    const letters = new RegExp(`^[${LETTER_CODE_ALPHABET}]{${LETTER_CODE_LENGTH / 2}}-[${LETTER_CODE_ALPHABET}]{${LETTER_CODE_LENGTH / 2}}$`);
    expect(shown.filter((code) => !letters.test(code))).toEqual([]);
    expect(backend.emails.map((email) => email.text).join("\n")).not.toMatch(/\n[0-9]{6}\n/);
    expect((await verify(backend, challenge, emailedCode(backend))).status).toBe(200);
  });

  it("refuses a code of digits, or one holding a digit of any script, as a body of another shape: before any challenge is looked at, so the same for a listed and an unlisted address, and no try is counted", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    const listed = challengeOf(await start(backend, "ana@example.com"));
    const right = emailedCode(backend);
    const unlisted = challengeOf(await start(backend, "cat@example.com"));
    const unknown = encodeBase64url(new Uint8Array(16));
    // Our cloud's kind, the same dressed as this kind, and letters in any other spelling than the one the app sends.
    const refused = [
      "123456",
      "000000",
      "１２３４５６",
      "١٢٣٤٥٦",
      "BC123456",
      "123456BC",
      "BCDF1234",
      `${right.slice(0, 7)}1`,
      "BCDF-GHJK",
      "bcdfghjk",
      "ABCDEFGH",
    ];
    for (const code of refused) {
      for (const challenge of [listed, unlisted, unknown]) {
        const answer = await verify(backend, challenge, code);
        expect([answer.status, answer.json], code).toEqual([400, { error: "invalid_request" }]);
      }
    }
    // Eleven refused codes on its challenge, past the wrong codes one takes: none counted, so the right code still signs in.
    expect((await verify(backend, listed, right)).status).toBe(200);
  });

  it("refuses the right code for an address taken off the list after its start, as a wrong one, and makes no user", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    // Made while the address was listed, before a restart with a list that leaves it out.
    const made = await newCode(backend.pool, "dan@example.com", backend.clock.now, { kind: "letters" });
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

describe("a stranger probing whether an address is listed", () => {
  const Probed = "ana@example.com";
  const HourMs = 3_600_000;
  const CodeMs = CODE_MINUTES * 60_000;
  // A guess as a stranger makes one: letters of the code's alphabet, right once in 20^8.
  const Guess = "BBBBBBBB";
  // The probed address on a server that lists it, and on one that lists only someone else.
  const Lists = { listed: [Probed], unlisted: ["zed@example.com"] } as const;

  /** What a stranger sees of an answer: its status, its headers but the date and the connection's, and its body, a challenge by its length alone. */
  function seen(answer: RawAnswer): unknown {
    const headers = Object.entries(answer.headers).filter(([name]) => !["date", "connection", "keep-alive"].includes(name));
    const body = answer.json === undefined ? new TextDecoder().decode(answer.body) : { ...answer.json };
    if (typeof body === "object" && "challenge" in body) {
      body.challenge = `${decodeBase64url(String(body.challenge))?.length} bytes`;
    }
    return { status: answer.status, headers: Object.fromEntries(headers), body };
  }

  interface Stranger {
    readonly backend: TestBackend;
    /** Asks for a code for the probed address from `source`, and keeps the challenge it was given, if any. */
    ask(source?: string): Promise<string>;
    /** One guess at the code for `challenge`. */
    guess(challenge: string): Promise<void>;
    /** `count` guesses at once on `challenge`, seen in no particular order. */
    race(challenge: string, count: number): Promise<void>;
  }

  /** Everything the stranger saw running `probe` against a server of its own with `list`, from the same clock. */
  async function transcript(list: readonly string[], probe: (stranger: Stranger) => Promise<void>): Promise<unknown[]> {
    const backend = await started({ allowedEmails: list });
    const saw: unknown[] = [];
    const verify = (challenge: string) => backend.send(json("POST", "/auth/email/verify", { challenge, code: Guess }));
    await probe({
      backend,
      async ask(source = "192.0.2.1") {
        const answer = await backend.send(json("POST", "/auth/email/start", { email: Probed }, [["x-real-ip", source]]));
        saw.push(seen(answer));
        return String(answer.json?.challenge ?? "none");
      },
      async guess(challenge) {
        saw.push(seen(await verify(challenge)));
      },
      async race(challenge, count) {
        const answers = await Promise.all(Array.from({ length: count }, () => verify(challenge)));
        saw.push(answers.map((answer) => JSON.stringify(seen(answer))).sort());
      },
    });
    return saw;
  }

  /** The probe's two transcripts, which must be one: what the stranger saw, whether or not the address is listed. */
  async function alike(probe: (stranger: Stranger) => Promise<void>): Promise<unknown[]> {
    const listed = await transcript(Lists.listed, probe);
    expect(await transcript(Lists.unlisted, probe)).toEqual(listed);
    return listed;
  }

  const outcomes = (saw: readonly unknown[]) =>
    saw.map((answer) => {
      const { status, body, headers } = answer as { status: number; body: Record<string, unknown>; headers: Partial<Record<string, string>> };
      return `${status} ${String(body.error ?? Object.keys(body))}${headers["retry-after"] === undefined ? "" : ` ${headers["retry-after"]}`}`;
    });

  it("is refused the address's sixth ask in a clock hour and its eleventh in a UTC day, with the same wait, from any sources", async () => {
    const saw = await alike(async (stranger) => {
      for (let ask = 0; ask < 6; ask += 1) {
        await stranger.ask(`192.0.2.${ask}`);
      }
      stranger.backend.clock.now += HourMs;
      for (let ask = 0; ask < 6; ask += 1) {
        await stranger.ask(`198.51.100.${ask}`);
      }
    });
    const ok = "200 challenge";
    // At 09:00 UTC: the hour ends at 10:00, and the day at midnight, 14 hours later.
    expect(outcomes(saw)).toEqual([ok, ok, ok, ok, ok, "429 rate_limited 3600", ok, ok, ok, ok, ok, "429 rate_limited 50400"]);
  });

  it("sees a challenge burn on its fifth wrong code, and every code after it expired", async () => {
    const saw = await alike(async (stranger) => {
      const challenge = await stranger.ask();
      for (let guess = 0; guess < 7; guess += 1) {
        await stranger.guess(challenge);
      }
    });
    expect(outcomes(saw).slice(1)).toEqual([...Array(5).fill("401 wrong_code"), "401 code_expired", "401 code_expired"]);
  });

  it("sees a challenge end at the millisecond a row's does, ten minutes after its ask, wherever in its minute that was", async () => {
    const saw = await alike(async (stranger) => {
      stranger.backend.clock.now += 12_345;
      const made = stranger.backend.clock.now;
      const challenge = await stranger.ask();
      stranger.backend.clock.now = made + CodeMs - 1;
      await stranger.guess(challenge);
      stranger.backend.clock.now = made + CodeMs;
      await stranger.guess(challenge);
    });
    expect(outcomes(saw).slice(1)).toEqual(["401 wrong_code", "401 code_expired"]);
  });

  it("sees a challenge live on across a restart of the server, to the same millisecond", async () => {
    const saw = await alike(async (stranger) => {
      const made = stranger.backend.clock.now;
      const challenge = await stranger.ask();
      await stranger.guess(challenge);
      await stranger.backend.restart();
      stranger.backend.clock.now = made + CodeMs - 1;
      await stranger.guess(challenge);
      stranger.backend.clock.now = made + CodeMs;
      await stranger.guess(challenge);
    });
    expect(outcomes(saw).slice(1)).toEqual(["401 wrong_code", "401 wrong_code", "401 code_expired"]);
  });

  it("sees guesses sent at once on one challenge counted one by one: of six, one expired; of two after four, the second", async () => {
    const saw = await alike(async (stranger) => {
      await stranger.race(await stranger.ask("192.0.2.1"), 6);
      const challenge = await stranger.ask("192.0.2.2");
      for (let guess = 0; guess < 4; guess += 1) {
        await stranger.guess(challenge);
      }
      await stranger.race(challenge, 2);
    });
    const errors = (answers: unknown) => (answers as string[]).map((answer) => (JSON.parse(answer) as { body: { error?: string } }).body.error).sort();
    expect(errors(saw[1])).toEqual(["code_expired", ...Array(5).fill("wrong_code")]);
    expect(errors(saw.at(-1))).toEqual(["code_expired", "wrong_code"]);
  });

  it("sees a challenge live on when the server's clock steps back, and end at its own millisecond once the clock passes it", async () => {
    const saw = await alike(async (stranger) => {
      const made = stranger.backend.clock.now;
      const challenge = await stranger.ask();
      stranger.backend.clock.now = made - HourMs;
      await stranger.guess(challenge);
      stranger.backend.clock.now = made + CodeMs - 1;
      await stranger.guess(challenge);
      stranger.backend.clock.now = made + CodeMs;
      await stranger.guess(challenge);
    });
    expect(outcomes(saw).slice(1)).toEqual(["401 wrong_code", "401 wrong_code", "401 code_expired"]);
  });

  it("sees an older challenge burn and end on its own while a newer one, asked for meanwhile, lives on", async () => {
    const saw = await alike(async (stranger) => {
      const made = stranger.backend.clock.now;
      const older = await stranger.ask("192.0.2.1");
      stranger.backend.clock.now += 1_000;
      const newer = await stranger.ask("192.0.2.2");
      for (let guess = 0; guess < 6; guess += 1) {
        await stranger.guess(older);
      }
      await stranger.guess(newer);
      stranger.backend.clock.now = made + CodeMs;
      await stranger.guess(newer);
      stranger.backend.clock.now = made + CodeMs + 1_000;
      await stranger.guess(newer);
    });
    expect(outcomes(saw).slice(2)).toEqual([...Array(5).fill("401 wrong_code"), "401 code_expired", "401 wrong_code", "401 wrong_code", "401 code_expired"]);
  });

  it("sees a challenge no server made, or one with its bytes changed, expired at once", async () => {
    const saw = await alike(async (stranger) => {
      const given = decodeBase64url(await stranger.ask()) ?? new Uint8Array();
      given[0] = (given[0] ?? 0) ^ 1;
      await stranger.guess(encodeBase64url(given));
      await stranger.guess(encodeBase64url(crypto.getRandomValues(new Uint8Array(16))));
    });
    expect(outcomes(saw).slice(1)).toEqual(["401 code_expired", "401 code_expired"]);
  });
});

describe("a standalone backend's list, changed across a restart", () => {
  const challengeOf = (answer: RawAnswer) => emailStartedSchema.parse(answer.json).challenge;
  const start = (backend: TestBackend, email: string) => backend.send(json("POST", "/auth/email/start", { email }));
  const verify = async (backend: TestBackend, challenge: string, code: string) => {
    const answer = await backend.send(json("POST", "/auth/email/verify", { challenge, code }));
    return answer.status === 200 ? "signed in" : String(answer.json?.error);
  };
  const usersNamed = async (backend: TestBackend, email: string) =>
    (await backend.pool.query("SELECT count(*)::int AS n FROM api.users WHERE email = $1", [email])).rows[0]?.n;

  it("answers an address added to it, for the challenge it was given while unlisted, as it did before: no code signs in on it, a new one does", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    const before = challengeOf(await start(backend, "cat@example.com"));
    await backend.restart({ allowedEmails: ["ana@example.com", "cat@example.com"] });
    const tries: string[] = [];
    for (let guess = 0; guess < 6; guess += 1) {
      tries.push(await verify(backend, before, "BBBBBBBB"));
    }
    expect(tries).toEqual([...Array(5).fill("wrong_code"), "code_expired"]);
    expect(await usersNamed(backend, "cat@example.com")).toBe(0);
    const after = challengeOf(await start(backend, "cat@example.com"));
    expect(await verify(backend, after, emailedCode(backend))).toBe("signed in");
  });

  it("refuses an address taken off it the code it was sent while listed, as a wrong one, burning its challenge, and makes no user", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com", "dan@example.com"] });
    const challenge = challengeOf(await start(backend, "dan@example.com"));
    const right = emailedCode(backend);
    await backend.restart({ allowedEmails: ["ana@example.com"] });
    expect([await verify(backend, challenge, right), await verify(backend, challenge, right)]).toEqual(["wrong_code", "code_expired"]);
    expect(await usersNamed(backend, "dan@example.com")).toBe(0);
    // Its asks are an unlisted address's from now on: nothing is sent.
    const sent = backend.emails.length;
    expect((await start(backend, "dan@example.com")).status).toBe(200);
    expect(backend.emails).toHaveLength(sent);
  });
});

describe("a standalone backend's start, before it serves", () => {
  const renew = (backend: TestBackend, session: string) => backend.send(json("POST", "/auth/token", { session }));
  // A user with no account yet: a request whose token is taken reaches the route, which answers that there is no bundle.
  const asked = async (backend: TestBackend, token: string) =>
    (await backend.send({ method: "GET", target: "/v1/blocks", headers: [bearer(token)] })).json?.error === "no_bundle" ? "taken" : "refused";
  const endedLines = (backend: TestBackend) => backend.logged.filter((line) => line.event === "auth.unlisted_ended").map((line) => line.fields);
  const revoked = async (backend: TestBackend, id: Uint8Array) =>
    (await backend.pool.query("SELECT revoked FROM api.sessions WHERE id = $1", [id])).rows[0]?.revoked;
  const revokedOfUser = async (backend: TestBackend, user: string) =>
    (await backend.pool.query("SELECT revoked FROM api.sessions WHERE user_id = $1", [user])).rows.map((row) => row.revoked);

  it("ends the sessions of a person taken off the list: their token from before is refused at once, and listing them again brings none back", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com", "dan@example.com"] });
    const dan = await emailSignIn(backend, "dan@example.com");
    expect(await asked(backend, dan.token)).toBe("taken");
    backend.clock.now += 60_000;
    await backend.restart({ allowedEmails: ["ana@example.com"] });
    const answer = await backend.send({ method: "GET", target: "/v1/blocks", headers: [bearer(dan.token)] });
    expect([answer.status, answer.json]).toEqual([401, { error: "unauthenticated" }]);
    expect(await revokedOfUser(backend, dan.user)).toEqual([backend.clock.now]);
    expect((await renew(backend, dan.session)).json).toEqual({ error: "unauthenticated" });
    await backend.restart({ allowedEmails: ["ana@example.com", "dan@example.com"] });
    expect((await renew(backend, dan.session)).json).toEqual({ error: "unauthenticated" });
    expect(await asked(backend, dan.token)).toBe("refused");
  });

  it("keeps a listed person's sessions: their token from before is taken after it, and their renewal answered", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com", "dan@example.com"] });
    const ana = await emailSignIn(backend, "ana@example.com");
    backend.clock.now += 60_000;
    await backend.restart({ allowedEmails: ["ana@example.com"] });
    expect(await asked(backend, ana.token)).toBe("taken");
    expect((await renew(backend, ana.session)).status).toBe(200);
    expect(await revokedOfUser(backend, ana.user)).toEqual([null]);
  });

  it("ends every live session of everyone off the list, of every kind, and one line counts them, naming nobody", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com", "dan@example.com", "eve@example.com"] });
    const now = backend.clock.now;
    const [ana, dan, eve] = await Promise.all(["ana", "dan", "eve"].map((name) => userForEmail(backend.pool, `${name}@example.com`, now)));
    if (ana === undefined || dan === undefined || eve === undefined) {
      throw new Error("three users");
    }
    // A dev user has no address, so no list holds it, though a standalone server signs none in.
    const dev = await userForDevName(backend.pool, "dev-moved", now);
    const grant = { id: new Uint8Array(32).fill(7), exp: now + 86_400_000 };
    const make = async (start: Omit<SessionStart, "identity">) => (await createSession(backend.pool, { identity: null, ...start }, now)).session.id;
    // An email sign-in's, a device pairing's, a web login's and a hands login's, a web device's and a dev user's.
    const off = [
      await make({ user: dan, method: "email" }),
      await make({ user: dan, method: "pairing", device: new Uint8Array(16).fill(1) }),
      await make({ user: dan, method: "pairing", grant }),
      await make({ user: dan, method: "pairing", grant: { ...grant, id: new Uint8Array(32).fill(8), untilEnd: true } }),
      await make({ user: eve, method: "pairing", device: new Uint8Array(16).fill(2), web: true }),
      await make({ user: dev, method: "dev" }),
    ];
    const listed = await make({ user: ana, method: "email" });
    // Already over, one signed out and one past its time: neither is live, so neither is counted or touched.
    const signedOut = await make({ user: eve, method: "email" });
    const lapsed = await make({ user: eve, method: "email" });
    await backend.pool.query("UPDATE api.sessions SET revoked = $2 WHERE id = $1", [signedOut, now]);
    await backend.pool.query("UPDATE api.sessions SET expires = $2 WHERE id = $1", [lapsed, now + 1]);
    backend.clock.now += 60_000;
    await backend.restart({ allowedEmails: ["ana@example.com"] });
    const at = backend.clock.now;
    expect(await Promise.all(off.map((id) => revoked(backend, id)))).toEqual(off.map(() => at));
    expect([await revoked(backend, listed), await revoked(backend, signedOut), await revoked(backend, lapsed)]).toEqual([null, now, null]);
    expect(endedLines(backend)).toEqual([{ sessions: 0 }, { sessions: off.length }]);
    expect(JSON.stringify(backend.logged)).not.toContain("example.com");
  });

  it("ends nothing at a start with nothing to end, and its line says so", async () => {
    const backend = await started({ allowedEmails: ["ana@example.com"] });
    const ana = await emailSignIn(backend, "ana@example.com");
    await backend.restart();
    expect(endedLines(backend)).toEqual([{ sessions: 0 }, { sessions: 0 }]);
    expect(await asked(backend, ana.token)).toBe("taken");
  });
});

describe("Sylo's own deployments, which have no list", () => {
  it.each(["staging", "production"] as const)(
    "on %s end no session at a start and log no such line: a token from before a restart is taken after it",
    async (deployment) => {
      const backend = await started({ deployment });
      const user = await emailSignIn(backend, "dan@example.com");
      backend.clock.now += 60_000;
      await backend.restart();
      expect((await backend.send({ method: "GET", target: "/v1/blocks", headers: [bearer(user.token)] })).json).toEqual({ error: "no_bundle" });
      expect((await backend.send(json("POST", "/auth/token", { session: user.session }))).status).toBe(200);
      expect(backend.logged.filter((line) => line.event === "auth.unlisted_ended")).toEqual([]);
    },
  );

  it.each(["staging", "production"] as const)(
    "on %s send every address a code of digits, and read a challenge no row holds as expired, a standalone server's unlisted one among them",
    async (deployment) => {
      const backend = await started({ deployment });
      const list = new SignInList({ allowedEmails: new Set(["ana@example.com"]), unlistedKey: createSecretKey(randomBytes(32)) });
      for (const email of ["ana@example.com", "cat@example.com"]) {
        const answer = await backend.send(json("POST", "/auth/email/start", { email }));
        expect([answer.status, emailedCode(backend)]).toEqual([200, expect.stringMatching(/^[0-9]{6}$/)]);
      }
      for (const challenge of [list.unlistedChallenge(backend.clock.now), crypto.getRandomValues(new Uint8Array(16))]) {
        const answer = await backend.send(json("POST", "/auth/email/verify", { challenge: encodeBase64url(challenge), code: "123456" }));
        expect([answer.status, answer.json]).toEqual([401, { error: "code_expired" }]);
      }
      // An address's sixth ask in the hour is refused and its fifth taken back when its email went nowhere, as before.
      backend.sending.outcome = "refused";
      expect((await backend.send(json("POST", "/auth/email/start", { email: "dan@example.com" }))).json).toEqual({ error: "email_failed" });
      backend.sending.outcome = "sent";
      for (let ask = 0; ask < 5; ask += 1) {
        expect((await backend.send(json("POST", "/auth/email/start", { email: "dan@example.com" }, [["x-real-ip", `192.0.2.${ask}`]]))).status).toBe(200);
      }
      expect((await backend.send(json("POST", "/auth/email/start", { email: "dan@example.com" }, [["x-real-ip", "192.0.2.9"]]))).json).toEqual({
        error: "rate_limited",
      });
    },
  );
});

describe("a standalone backend with no sender", () => {
  const Line = /^Sylo sign-in code for ana@example\.com: ([B-DF-HJ-KM-NP-TV-Z]{4}-[B-DF-HJ-KM-NP-TV-Z]{4}) \(it works once, for 10 minutes\)\n$/;

  /** Signs in with the code the backend printed, as the server's owner reads it from the output. */
  async function printedSignIn(backend: TestBackend): Promise<{ readonly user: SignedIn; readonly code: string }> {
    const { challenge } = emailStartedSchema.parse((await backend.send(json("POST", "/auth/email/start", { email: "ana@example.com" }))).json);
    const code = (backend.printed.at(-1)?.match(Line)?.[1] ?? "").replace("-", "");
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
