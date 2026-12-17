// The review sign-in (docs/ops/secrets.md, "Review sign-in"): one address with a fixed code, held in `REVIEW_LOGIN`, for the store reviewers, on
// staging and on production.
import { emailStartedSchema, signedInSchema } from "@sylo/protocol/api/auth";
import { afterEach, describe, expect, it } from "vitest";
import { PRODUCTION_REVIEW_DOMAIN } from "../config.ts";
import { openEdition } from "../edition-open.ts";
import { json, startBackend, type TestBackend } from "../test/backend.ts";
import { MAX_ATTEMPTS, MAX_CODES_PER_DAY, newCode, REVIEW_CODES_PER_DAY, REVIEW_WRONG_PER_HOUR, takeCode } from "./email-codes.ts";
import { OPEN_SEND_LIMITS } from "./open-send-limits.ts";

const REVIEW = { email: "reviewer-0a1b2c3d@example.com", code: "424242" };
// Production's, at the one domain it takes: the domain is read from the config, so no address of ours is written here.
const PRODUCTION_REVIEW = { email: `review-fixture@${PRODUCTION_REVIEW_DOMAIN}`, code: "424242" };
const HOUR_MS = 3_600_000;
// What a log line tags a request sent with no `x-real-ip` by: its connection's address, under the process's salt, as any source is tagged.
const CONNECTION_TAG = expect.stringMatching(/^[0-9a-f]{8}$/);
// For the tests of an address's day in the database: the edition's own limits, raised past it, would otherwise stop an hour's asks first.
const RAISED = { codeSends: "raised" } as const;

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function staging(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ deployment: "staging", reviewLogin: REVIEW, ...options });
  backends.push(backend);
  return backend;
}

async function start(backend: TestBackend, email: string) {
  const answer = await backend.send(json("POST", "/auth/email/start", { email }));
  return { answer, challenge: answer.status === 200 ? emailStartedSchema.parse(answer.json).challenge : "" };
}

const verify = (backend: TestBackend, challenge: string, code: string) => backend.send(json("POST", "/auth/email/verify", { challenge, code }));

describe("the review sign-in", () => {
  it("signs the reviewer in with the fixed code, sending no email, and again the next time to the same account", async () => {
    const backend = await staging();
    const first = await start(backend, REVIEW.email);
    expect(first.answer.status).toBe(200);
    expect(backend.emails).toEqual([]);
    const signedIn = await verify(backend, first.challenge, REVIEW.code);
    expect(signedIn.status).toBe(200);
    const user = signedInSchema.parse(signedIn.json).user;
    // A challenge is used once.
    expect((await verify(backend, first.challenge, REVIEW.code)).json).toEqual({ error: "code_expired" });
    const second = await start(backend, REVIEW.email);
    expect(signedInSchema.parse((await verify(backend, second.challenge, REVIEW.code)).json).user).toBe(user);
  });

  it("answers the address in any spelling the sign-in folds to lower case", async () => {
    const backend = await staging();
    const { challenge } = await start(backend, REVIEW.email.toUpperCase());
    expect((await verify(backend, challenge, REVIEW.code)).status).toBe(200);
    expect(backend.emails).toEqual([]);
  });

  it("takes a wrong code as any sign-in does: a few tries, and the last one burns the challenge even for the right code", async () => {
    const backend = await staging();
    const { challenge } = await start(backend, REVIEW.email);
    for (let tried = 0; tried < MAX_ATTEMPTS; tried++) {
      expect((await verify(backend, challenge, "000000")).json).toEqual({ error: "wrong_code" });
    }
    expect((await verify(backend, challenge, REVIEW.code)).json).toEqual({ error: "code_expired" });
  });

  it("logs each wrong code on the review address, with whether it burned the challenge and never the code", async () => {
    const backend = await staging();
    const { challenge } = await start(backend, REVIEW.email);
    for (let tried = 0; tried < MAX_ATTEMPTS; tried++) {
      await verify(backend, challenge, `00000${tried}`);
    }
    const wrong = backend.logged.filter((entry) => entry.event === "auth.review_login" && entry.fields.step === "wrong_code");
    expect(wrong.map((entry) => entry.fields)).toEqual([
      ...Array.from({ length: MAX_ATTEMPTS - 1 }, () => ({ step: "wrong_code", burned: false, source: CONNECTION_TAG })),
      { step: "wrong_code", burned: true, source: CONNECTION_TAG },
    ]);
    const everything = JSON.stringify(backend.logged);
    expect(everything).not.toContain(REVIEW.email);
    for (let tried = 0; tried < MAX_ATTEMPTS; tried++) {
      expect(everything).not.toContain(`00000${tried}`);
    }
  });

  it("logs nothing of another address's wrong code", async () => {
    const backend = await staging();
    const { challenge } = await start(backend, "person@example.com");
    await verify(backend, challenge, "000000");
    expect(backend.logged.filter((entry) => entry.event === "auth.review_login")).toEqual([]);
  });

  // The config refuses both at start; the routes ask the same rule again on each request, so a backend that held one anyway treats it as any address.
  it.each([
    ["a local backend", { deployment: "local", reviewLogin: REVIEW }],
    ["a production backend whose review address is on another domain", { deployment: "production", reviewLogin: REVIEW }],
    [
      "a production backend whose review address is on a subdomain of its own",
      { deployment: "production", reviewLogin: { ...REVIEW, email: `review-fixture@mail.${PRODUCTION_REVIEW_DOMAIN}` } },
    ],
  ] as const)("is checked on each request: %s that held it anyway sends a code like any other", async (_, options) => {
    const backend = await startBackend(options);
    backends.push(backend);
    const { answer, challenge } = await start(backend, options.reviewLogin.email);
    expect(answer.status).toBe(200);
    expect(backend.emails).toHaveLength(1);
    const sent = (backend.emails.at(-1)?.text ?? "").match(/\n([0-9]{6})\n/)?.[1] ?? "";
    if (sent !== REVIEW.code) {
      expect((await verify(backend, challenge, REVIEW.code)).json).toEqual({ error: "wrong_code" });
    }
    expect(backend.logged.filter((entry) => entry.event === "auth.review_login")).toEqual([]);
  });

  it("signs the reviewer in on production too, for an address at production's own domain, sending no email", async () => {
    const backend = await startBackend({ deployment: "production", reviewLogin: PRODUCTION_REVIEW });
    backends.push(backend);
    const { answer, challenge } = await start(backend, PRODUCTION_REVIEW.email);
    expect(answer.status).toBe(200);
    expect(backend.emails).toEqual([]);
    expect((await verify(backend, challenge, PRODUCTION_REVIEW.code)).status).toBe(200);
    const everything = JSON.stringify(backend.logged);
    expect(everything).not.toContain(PRODUCTION_REVIEW.email);
    expect(everything).not.toContain(PRODUCTION_REVIEW.code);
  });

  it("is the fixed code for that address alone: on another address it is a wrong code like any other, counted against that challenge", async () => {
    const backend = await staging();
    const { challenge } = await start(backend, "person@example.com");
    const sent = (backend.emails.at(-1)?.text ?? "").match(/\n([0-9]{6})\n/)?.[1] ?? "";
    // One time in a million the emailed code is the fixed one, and then the answer says nothing.
    if (sent !== REVIEW.code) {
      const wrong = sent === "000000" ? "111111" : "000000";
      const withReviewCode = await verify(backend, challenge, REVIEW.code);
      const withAnyWrongCode = await verify(backend, challenge, wrong);
      expect([withReviewCode.status, withReviewCode.json]).toEqual([withAnyWrongCode.status, withAnyWrongCode.json]);
      expect(withReviewCode.json).toEqual({ error: "wrong_code" });
      const { rows } = await backend.pool.query("SELECT attempts FROM api.email_codes WHERE email = $1", ["person@example.com"]);
      expect(rows).toEqual([{ attempts: 2 }]);
    }
    expect(backend.logged.filter((entry) => entry.event === "auth.review_login")).toEqual([]);
  });

  it("gives an ordinary account and an ordinary session: what the backend keeps of the reviewer is what it keeps of anyone who signs in by email", async () => {
    const backend = await staging();
    const review = await start(backend, REVIEW.email);
    const reviewer = await verify(backend, review.challenge, REVIEW.code);
    const person = await start(backend, "person@example.com");
    const code = (backend.emails.at(-1)?.text ?? "").match(/\n([0-9]{6})\n/)?.[1] ?? "";
    const other = await verify(backend, person.challenge, code);
    expect(Object.keys(reviewer.json as object).sort()).toEqual(Object.keys(other.json as object).sort());
    // Every column of each row but those that name the row or the person: a plan, a grant or a flag the reviewer alone had would show here.
    const rowsOf = async (sql: string, email: string) => (await backend.pool.query(sql, [email])).rows.map((row) => row.kept);
    const user = "SELECT to_jsonb(u) - 'id' - 'email' - 'account' AS kept FROM api.users u WHERE u.email = $1";
    const session = "SELECT to_jsonb(s) - 'id' - 'user_id' - 'secret_hash' AS kept FROM api.sessions s JOIN api.users u ON u.id = s.user_id WHERE u.email = $1";
    expect(await rowsOf(user, REVIEW.email)).toHaveLength(1);
    expect(await rowsOf(user, REVIEW.email)).toEqual(await rowsOf(user, "person@example.com"));
    expect(await rowsOf(session, REVIEW.email)).toHaveLength(1);
    expect(await rowsOf(session, REVIEW.email)).toEqual(await rowsOf(session, "person@example.com"));
  });

  it("expires with the challenge, like any code", async () => {
    const backend = await staging();
    const { challenge } = await start(backend, REVIEW.email);
    backend.clock.now += 60 * 60_000;
    expect((await verify(backend, challenge, REVIEW.code)).json).toEqual({ error: "code_expired" });
  });

  it("gives no other address the higher day: variants of the review address stay at the ordinary ten", async () => {
    const backend = await staging(RAISED);
    const [local = "", domain = ""] = REVIEW.email.split("@");
    for (const other of [`${local}+1@${domain}`, `x${REVIEW.email}`, "person@example.com"]) {
      let made = 0;
      for (let asked = 0; asked < MAX_CODES_PER_DAY + 3; asked++) {
        if ((await start(backend, other)).answer.status === 200) {
          made++;
        }
      }
      expect(made).toBe(MAX_CODES_PER_DAY);
    }
  });

  it("gives the higher day to nobody when no review login is configured", async () => {
    const backend = await staging({ ...RAISED, reviewLogin: undefined });
    let made = 0;
    for (let asked = 0; asked < MAX_CODES_PER_DAY + 3; asked++) {
      if ((await start(backend, REVIEW.email)).answer.status === 200) {
        made++;
      }
    }
    expect(made).toBe(MAX_CODES_PER_DAY);
  });

  it("keeps the wrong-code lockout on a challenge made late in a long day of codes", async () => {
    const backend = await staging();
    let challenge = "";
    for (let asked = 0; asked < MAX_CODES_PER_DAY + 3; asked++) {
      challenge = (await start(backend, REVIEW.email)).challenge;
    }
    for (let tried = 0; tried < MAX_ATTEMPTS; tried++) {
      expect((await verify(backend, challenge, "000000")).json).toEqual({ error: "wrong_code" });
    }
    expect((await verify(backend, challenge, REVIEW.code)).json).toEqual({ error: "code_expired" });
  });

  it("is the fixed code for that address alone: another address is sent a code by email as before", async () => {
    const backend = await staging();
    const { answer } = await start(backend, "person@example.com");
    expect(answer.status).toBe(200);
    expect(backend.emails).toHaveLength(1);
    expect(backend.emails[0]).toMatchObject({ to: "person@example.com" });
  });

  it("is logged without the address or the code", async () => {
    const backend = await staging();
    const { challenge } = await start(backend, REVIEW.email);
    await verify(backend, challenge, REVIEW.code);
    const events = backend.logged.filter((entry) => entry.event === "auth.review_login");
    expect(events.map((entry) => entry.fields)).toEqual([
      { step: "started", source: CONNECTION_TAG },
      { step: "signed_in", source: CONNECTION_TAG },
    ]);
    const everything = JSON.stringify(backend.logged);
    expect(everything).not.toContain(REVIEW.code);
    expect(everything).not.toContain(REVIEW.email);
  });

  it("is inert while REVIEW_LOGIN is unset: the same address is sent a code, and the fixed one signs nobody in", async () => {
    const backend = await staging({ reviewLogin: undefined });
    const { answer, challenge } = await start(backend, REVIEW.email);
    expect(answer.status).toBe(200);
    expect(backend.emails).toHaveLength(1);
    const text = backend.emails.at(-1)?.text ?? "";
    const sent = text.match(/\n([0-9]{6})\n/)?.[1] ?? "";
    // A random code that happens to be the fixed one would be a one in a million chance; the point is that nothing special is checked.
    if (sent !== REVIEW.code) {
      expect((await verify(backend, challenge, REVIEW.code)).json).toEqual({ error: "wrong_code" });
    }
    expect(backend.logged.filter((entry) => entry.event === "auth.review_login")).toEqual([]);
  });
});

describe("the review address's wrong codes, counted over all its challenges", () => {
  // Wrong codes on the review address until it pauses, each on a challenge of its own run of `MAX_ATTEMPTS`; the answers, for a look at what they say.
  async function guessUntilPaused(backend: TestBackend) {
    const answers: Awaited<ReturnType<typeof verify>>[] = [];
    let challenge = "";
    for (let tried = 0; tried < REVIEW_WRONG_PER_HOUR; tried++) {
      challenge = tried % MAX_ATTEMPTS === 0 ? (await start(backend, REVIEW.email)).challenge : challenge;
      answers.push(await verify(backend, challenge, String(tried).padStart(6, "0")));
    }
    return answers;
  }

  it("pauses the sign-in once they reach the hour's limit: no new challenge, and a challenge made before takes not even the right code", async () => {
    const backend = await staging();
    const early = await start(backend, REVIEW.email);
    const guesses = await guessUntilPaused(backend);
    expect(guesses.map((answer) => answer.json)).toEqual(Array.from({ length: REVIEW_WRONG_PER_HOUR }, () => ({ error: "wrong_code" })));
    const paused = await start(backend, REVIEW.email);
    expect([paused.answer.status, paused.answer.json, paused.answer.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, "600"]);
    const refused = await verify(backend, early.challenge, REVIEW.code);
    expect([refused.status, refused.json]).toEqual([401, { error: "code_expired" }]);
    // A wrong code now is not looked at either, so it is no guess: nothing is counted against the challenge.
    expect((await verify(backend, early.challenge, "999999")).json).toEqual({ error: "code_expired" });
    const { rows } = await backend.pool.query(
      "SELECT coalesce(sum(attempts), 0)::int AS wrong, count(*) FILTER (WHERE state = 'used')::int AS used FROM api.email_codes",
    );
    expect(rows).toEqual([{ wrong: REVIEW_WRONG_PER_HOUR, used: 0 }]);
    expect((await backend.pool.query("SELECT 1 FROM api.sessions")).rowCount).toBe(0);
    const refusals = backend.logged.filter((entry) => entry.event === "auth.review_login" && entry.fields.step === "refused");
    expect(refusals.map((entry) => entry.fields)).toEqual([
      { step: "refused", at: "start", reason: "paused", source: CONNECTION_TAG },
      { step: "refused", at: "verify", reason: "paused", source: CONNECTION_TAG },
      { step: "refused", at: "verify", reason: "paused", source: CONNECTION_TAG },
    ]);
    // Neither the answers nor the log say the code or the address, whatever was tried.
    const said = JSON.stringify([backend.logged, guesses, paused.answer, refused]);
    expect(said).not.toContain(REVIEW.code);
    expect(said).not.toContain(REVIEW.email);
    expect(said).not.toContain("999999");
  });

  it("lets the reviewer in again once the hour has moved on, and never pauses anyone else's sign-in", async () => {
    const backend = await staging();
    await guessUntilPaused(backend);
    expect((await start(backend, REVIEW.email)).answer.status).toBe(429);
    const person = await start(backend, "person@example.com");
    const code = (backend.emails.at(-1)?.text ?? "").match(/\n([0-9]{6})\n/)?.[1] ?? "";
    expect((await verify(backend, person.challenge, code)).status).toBe(200);
    backend.clock.now += HOUR_MS - 1;
    expect((await start(backend, REVIEW.email)).answer.status).toBe(429);
    backend.clock.now += 1;
    const { answer, challenge } = await start(backend, REVIEW.email);
    expect(answer.status).toBe(200);
    expect((await verify(backend, challenge, REVIEW.code)).status).toBe(200);
  });

  it("stays open one wrong code short of the limit, and counts no other address's wrong codes", async () => {
    const backend = await staging(RAISED);
    for (let asked = 0; asked < 3; asked++) {
      const { challenge } = await start(backend, `person-${asked}@example.com`);
      for (let tried = 0; tried < MAX_ATTEMPTS; tried++) {
        await verify(backend, challenge, `99999${tried}`);
      }
    }
    let challenge = "";
    for (let tried = 0; tried < REVIEW_WRONG_PER_HOUR - 1; tried++) {
      challenge = tried % MAX_ATTEMPTS === 0 ? (await start(backend, REVIEW.email)).challenge : challenge;
      expect((await verify(backend, challenge, "000000")).json).toEqual({ error: "wrong_code" });
    }
    expect((await verify(backend, challenge, REVIEW.code)).status).toBe(200);
  });

  it("counts tries made at once one by one, so a burst on many challenges gets no more guesses than the limit", async () => {
    const backend = await staging();
    const challenges: string[] = [];
    for (let made = 0; made < 6; made++) {
      challenges.push((await start(backend, REVIEW.email)).challenge);
    }
    const answers = await Promise.all(challenges.flatMap((challenge) => [0, 1, 2, 3].map((tried) => verify(backend, challenge, `11111${tried}`))));
    expect(answers.filter((answer) => (answer.json as { error?: string }).error === "wrong_code")).toHaveLength(REVIEW_WRONG_PER_HOUR);
    expect(answers.filter((answer) => (answer.json as { error?: string }).error === "code_expired")).toHaveLength(24 - REVIEW_WRONG_PER_HOUR);
    const { rows } = await backend.pool.query("SELECT coalesce(sum(attempts), 0)::int AS wrong FROM api.email_codes");
    expect(rows).toEqual([{ wrong: REVIEW_WRONG_PER_HOUR }]);
  });

  // Straight at the code table, with no route between. The test holds the address's own lock (the one `newCode` and `takeCode` take) on a
  // connection of its own, so every try is waiting at it before the first is counted: what happens at the lock is then seen, not raced for.
  async function holdAddressLock(backend: TestBackend): Promise<() => Promise<void>> {
    const client = await backend.pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`email-code:${REVIEW.email}`]);
    return async () => {
      await client.query("COMMIT");
      client.release();
    };
  }

  async function reviewChallenges(backend: TestBackend, count: number): Promise<Uint8Array[]> {
    const challenges: Uint8Array[] = [];
    for (let made = 0; made < count; made++) {
      const created = await newCode(backend.pool, REVIEW.email, backend.clock.now, { fixed: REVIEW.code });
      challenges.push(typeof created === "string" ? new Uint8Array() : created.challenge);
    }
    return challenges;
  }

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("waits at the address's lock before a try is looked at, so tries at once on many challenges are counted one by one", async () => {
    const backend = await staging();
    const challenges = await reviewChallenges(backend, 24);
    const release = await holdAddressLock(backend);
    let answered = 0;
    const review = { email: REVIEW.email, stopped: () => false };
    const tries = challenges.map((challenge) =>
      takeCode(backend.pool, challenge, "000000", backend.clock.now, { review }).finally(() => {
        answered += 1;
      }),
    );
    await pause(500);
    const answeredWhileHeld = answered;
    await release();
    const taken = await Promise.all(tries);
    // None was looked at while the lock was held elsewhere.
    expect(answeredWhileHeld).toBe(0);
    expect(taken.filter((outcome) => outcome === "wrong_code")).toHaveLength(REVIEW_WRONG_PER_HOUR);
    expect(taken.filter((outcome) => outcome === "review_paused")).toHaveLength(24 - REVIEW_WRONG_PER_HOUR);
    const { rows } = await backend.pool.query("SELECT coalesce(sum(attempts), 0)::int AS wrong FROM api.email_codes");
    expect(rows).toEqual([{ wrong: REVIEW_WRONG_PER_HOUR }]);
  });

  it("asks whether the asker is stopped under that lock, after the try before it was counted: tries at once get no more than the asker's own", async () => {
    const backend = await staging();
    const challenges = await reviewChallenges(backend, 6);
    const release = await holdAddressLock(backend);
    let counted = 0;
    const tries = {
      review: { email: REVIEW.email, stopped: () => counted >= 3 },
      wrong: () => {
        counted += 1;
      },
    };
    const all = challenges.map((challenge) => takeCode(backend.pool, challenge, "000000", backend.clock.now, tries));
    // All six are at the lock, none yet asked or counted.
    await pause(500);
    const countedWhileHeld = counted;
    await release();
    const taken = await Promise.all(all);
    expect(countedWhileHeld).toBe(0);
    expect(taken.filter((outcome) => outcome === "wrong_code")).toHaveLength(3);
    expect(taken.filter((outcome) => outcome === "review_stopped")).toHaveLength(3);
  });

  it("pauses nothing where no review login is configured: the same address is an address like any other", async () => {
    const backend = await staging({ ...RAISED, reviewLogin: undefined });
    for (let asked = 0; asked < 3; asked++) {
      const { challenge } = await start(backend, REVIEW.email);
      for (let tried = 0; tried < MAX_ATTEMPTS; tried++) {
        await verify(backend, challenge, "000000");
      }
    }
    expect((await start(backend, REVIEW.email)).answer.status).toBe(200);
  });
});

describe("the review sign-in and the open edition's backend-wide count", () => {
  // The open edition's gate whatever API_TEST_EDITION names: at its own limits, or with the backend stopping after two codes an hour.
  const open = () => openEdition();
  const stoppingAtTwo = () => openEdition({ codeSends: { ...OPEN_SEND_LIMITS, overallHour: 2 } });

  it("takes none of the count: a whole day of its codes, past the backend's hour, goes, and the next address is still sent its code", async () => {
    expect(REVIEW_CODES_PER_DAY).toBeGreaterThan(OPEN_SEND_LIMITS.overallHour);
    const backend = await staging({ edition: open() });
    const answers: number[] = [];
    for (let asked = 0; asked < REVIEW_CODES_PER_DAY + 5; asked++) {
      answers.push((await start(backend, REVIEW.email)).answer.status);
    }
    // Its own day still ends it, in the database, as for any address.
    expect(answers).toEqual([...Array.from({ length: REVIEW_CODES_PER_DAY }, () => 200), 429, 429, 429, 429, 429]);
    expect(backend.logged.filter((entry) => entry.event === "auth.send_limited")).toEqual([]);
    expect(backend.emails).toEqual([]);
    expect((await start(backend, "person@example.com")).answer.status).toBe(200);
    expect(backend.emails).toHaveLength(1);
  });

  it("leaves out its codes alone: every other address's still count toward the backend's stop, which then refuses it too", async () => {
    const backend = await staging({ edition: stoppingAtTwo() });
    for (let asked = 0; asked < 5; asked++) {
      expect((await start(backend, REVIEW.email)).answer.status).toBe(200);
    }
    expect((await start(backend, "a@example.com")).answer.status).toBe(200);
    expect((await start(backend, "b@example.com")).answer.status).toBe(200);
    for (const email of ["c@example.com", REVIEW.email]) {
      const { answer } = await start(backend, email);
      expect([answer.status, answer.json, answer.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, "600"]);
    }
    expect(backend.logged.filter((entry) => entry.event === "auth.send_limited").map((entry) => entry.fields)).toEqual([
      { limit: "global" },
      { limit: "global" },
    ]);
  });

  const [local = "", domain = ""] = REVIEW.email.split("@");
  it.each([
    ["a variant of its address, on staging", { deployment: "staging", reviewLogin: REVIEW }, [`${local}+1@${domain}`, `x${REVIEW.email}`]],
    ["its address, on a local backend that held it anyway", { deployment: "local", reviewLogin: REVIEW }, [REVIEW.email, REVIEW.email]],
    ["its address, on a production backend that held it on another domain", { deployment: "production", reviewLogin: REVIEW }, [REVIEW.email, REVIEW.email]],
    ["its address, on staging with no review login set", { deployment: "staging", reviewLogin: undefined }, [REVIEW.email, REVIEW.email]],
  ] as const)("gives no other address that way out: %s counts toward the backend's stop", async (_, options, asks) => {
    const backend = await startBackend({ ...options, edition: stoppingAtTwo() });
    backends.push(backend);
    for (const email of asks) {
      expect((await start(backend, email)).answer.status).toBe(200);
    }
    expect(backend.emails).toHaveLength(2);
    expect((await start(backend, "person@example.com")).answer.json).toEqual({ error: "rate_limited" });
    expect(backend.logged).toContainEqual({ event: "auth.send_limited", fields: { limit: "global" } });
  });
});
