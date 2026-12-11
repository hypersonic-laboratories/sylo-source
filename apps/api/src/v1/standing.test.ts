// Rules 184, 185, 220 and 221 against the real backend, and the check the invite routes take up (rules 186 and 188, steps 1 and 2): standing for the
// account itself, the terms and AI consent records moving only forward, and a restriction or a missing or older terms record refusing what it should.
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import { act, person, personReport, read, report, write } from "../test/people.ts";
import { standingOf, standingRefusal } from "./standing.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const MULTIPLAYER = "2026-11-01";
/** A deployment's review sign-in (`REVIEW_LOGIN`): an address of the test domain, and a code. */
const REVIEW = { email: "reviewer-0a1b2c3d@example.com", code: "424242" };

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c"], ...options });
  backends.push(backend);
  return backend;
}

describe("get_standing (rule 184)", () => {
  it("answers the account's own standing, with the multiplayer terms version only where the deployment names one", async () => {
    const plain = await started();
    const ana = await person(plain, "dev-a");
    expect((await read(plain, ana, "/v1/standing")).json).toEqual({ restricted: false });
    const named = await started({ multiplayerTerms: MULTIPLAYER });
    const ben = await person(named, "dev-b");
    expect((await read(named, ben, "/v1/standing")).json).toEqual({ restricted: false, required: MULTIPLAYER });
    expect((await write(named, ben, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
    expect((await read(named, ben, "/v1/standing")).json).toEqual({ restricted: false, terms: { version: MULTIPLAYER, at: START }, required: MULTIPLAYER });
  });

  it("needs the account, and answers for no other: there is no way to name one", async () => {
    const backend = await started();
    const fresh = await devSignIn(backend, "dev-c");
    const answer = await backend.send({ method: "GET", target: "/v1/standing", headers: [bearer(fresh.token)] });
    expect([answer.status, answer.json]).toEqual([409, { error: "no_bundle" }]);
    const ana = await person(backend, "dev-a");
    expect((await read(backend, ana, "/v1/standing?account=x")).json).toEqual({ error: "invalid_request" });
  });
});

describe("put_terms (rule 185)", () => {
  it("records the version and when, moves only forward, and answers the record as it stands", async () => {
    const backend = await started({ multiplayerTerms: MULTIPLAYER });
    const ana = await person(backend, "dev-a");
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2026-10-01" })).json).toEqual({ version: "2026-10-01", at: START });
    backend.clock.now += 1000;
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2026-11-01" })).json).toEqual({ version: "2026-11-01", at: START + 1000 });
    backend.clock.now += 1000;
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2026-09-30" })).json).toEqual({ version: "2026-11-01", at: START + 1000 });
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2026-11-01" })).json).toEqual({ version: "2026-11-01", at: START + 1000 });
  });

  it("takes only a day of the Gregorian calendar written YYYY-MM-DD, with a request proof, and no other member", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2024-02-29" })).status).toBe(200);
    for (const version of ["2026-02-29", "2026-13-01", "2026-04-31", "2026-1-01", "26-01-01", "2026-01-01T00:00", "", 20260101]) {
      const answer = await write(backend, ana, "PUT", "/v1/terms", { version });
      expect([answer.status, answer.json], String(version)).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2026-01-01", text: "the Terms" })).json).toEqual({ error: "invalid_request" });
    const unproven = await backend.send({ method: "PUT", target: "/v1/terms", headers: [bearer(ana.token)], body: '{"version":"2026-01-01"}' });
    expect([unproven.status, unproven.json]).toEqual([401, { error: "proof_required" }]);
  });
});

describe("put_terms refuses a version dated ahead (rule 185)", () => {
  it("refuses a version later than the multiplayer terms version the deployment names where that is after today, and records nothing", async () => {
    const backend = await started({ multiplayerTerms: MULTIPLAYER });
    const ana = await person(backend, "dev-a");
    for (const version of ["2026-11-02", "9999-12-31"]) {
      const answer = await write(backend, ana, "PUT", "/v1/terms", { version });
      expect([answer.status, answer.json], version).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await read(backend, ana, "/v1/standing")).json).toEqual({ restricted: false, required: MULTIPLAYER });
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: MULTIPLAYER })).json).toEqual({ version: MULTIPLAYER, at: START });
  });

  it("takes Terms published after the named version up to today in UTC, and refuses a day after, even 9999-12-31", async () => {
    // Sylo publishes newer Terms than the deployment names, and the app ships them: an honest device's version is recorded.
    const backend = await started({ multiplayerTerms: "2026-09-01" });
    const ana = await person(backend, "dev-a");
    // START is 2026-10-08 at 09:00 UTC.
    for (const version of ["2026-10-09", "9999-12-31"]) {
      const answer = await write(backend, ana, "PUT", "/v1/terms", { version });
      expect([answer.status, answer.json], version).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2026-10-08" })).json).toEqual({ version: "2026-10-08", at: START });
    expect((await read(backend, ana, "/v1/standing")).json).toEqual({
      restricted: false,
      terms: { version: "2026-10-08", at: START },
      required: "2026-09-01",
    });
    // A moment before UTC midnight is still that day: the next day's version waits for it.
    backend.clock.now = Date.UTC(2026, 9, 8, 23, 59, 59, 999);
    const ben = await person(backend, "dev-b");
    const early = await write(backend, ben, "PUT", "/v1/terms", { version: "2026-10-09" });
    expect([early.status, early.json]).toEqual([400, { error: "invalid_request" }]);
    expect((await write(backend, ben, "PUT", "/v1/terms", { version: "2026-10-08" })).json).toEqual({ version: "2026-10-08", at: backend.clock.now });
  });

  it("refuses a version later than today in UTC where the deployment names none, so a later named version isn't met ahead", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    // START is 2026-10-08 at 09:00 UTC.
    expect((await write(backend, ana, "PUT", "/v1/terms", { version: "2026-10-08" })).json).toEqual({ version: "2026-10-08", at: START });
    for (const version of ["2026-10-09", "9999-12-31"]) {
      const answer = await write(backend, ana, "PUT", "/v1/terms", { version });
      expect([answer.status, answer.json], version).toEqual([400, { error: "invalid_request" }]);
    }
    // The next UTC day takes it; a sign-in made then, as the earlier one's session has run out.
    backend.clock.now = Date.UTC(2026, 9, 9);
    const ben = await person(backend, "dev-b");
    expect((await write(backend, ben, "PUT", "/v1/terms", { version: "2026-10-09" })).json).toEqual({ version: "2026-10-09", at: backend.clock.now });
  });
});

describe("what a restriction and the terms refuse (the people spec, rules 13 and 15)", () => {
  it("refuses a restricted account first, then one with no terms, older terms, or in a deployment that names no version", async () => {
    const backend = await started({ multiplayerTerms: MULTIPLAYER });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    // `null` for a deployment that names no version.
    const check = async (required: string | null = MULTIPLAYER) =>
      standingRefusal(await standingOf(backend.pool, ben.user, backend.clock.now), required ?? undefined);
    expect(await check()).toBe("terms_required");
    expect((await write(backend, ben, "PUT", "/v1/terms", { version: "2026-10-31" })).status).toBe(200);
    expect(await check()).toBe("terms_required");
    expect((await write(backend, ben, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
    expect(await check()).toBeUndefined();
    expect(await check(null)).toBe("terms_required");
    const reported = await report(backend, ana, personReport(ben));
    expect((await act(backend, String(reported.json?.id), "restrict", "spam")).status).toBe(200);
    expect(await check()).toBe("restricted");
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({
      restricted: true,
      reason: "spam",
      terms: { version: MULTIPLAYER, at: START },
      required: MULTIPLAYER,
    });
    // A restriction changes nothing else of the account: its own requests carry on.
    expect((await read(backend, ben, "/v1/blocks")).status).toBe(200);
    expect((await write(backend, ben, "PUT", `/v1/blocks/${ana.id}`)).status).toBe(200);
  });
});

describe("the AI consent record (rules 184, 220 and 221)", () => {
  it("records the version and when, moves only forward, is answered in the standing, and goes when the person withdraws", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    expect((await read(backend, ana, "/v1/standing")).json).toEqual({ restricted: false });
    expect((await write(backend, ana, "PUT", "/v1/ai-consent", { version: "2026-10-01" })).json).toEqual({ version: "2026-10-01", at: START });
    backend.clock.now += 1000;
    expect((await write(backend, ana, "PUT", "/v1/ai-consent", { version: "2026-10-08" })).json).toEqual({ version: "2026-10-08", at: START + 1000 });
    backend.clock.now += 1000;
    expect((await write(backend, ana, "PUT", "/v1/ai-consent", { version: "2026-09-30" })).json).toEqual({ version: "2026-10-08", at: START + 1000 });
    expect((await read(backend, ana, "/v1/standing")).json).toEqual({ restricted: false, ai_consent: { version: "2026-10-08", at: START + 1000 } });
    // withdrawn: the record goes, and a second withdrawal answers alike
    expect((await write(backend, ana, "DELETE", "/v1/ai-consent")).json).toEqual({});
    expect((await read(backend, ana, "/v1/standing")).json).toEqual({ restricted: false });
    expect((await write(backend, ana, "DELETE", "/v1/ai-consent")).json).toEqual({});
    const rows = await backend.pool.query("SELECT count(*)::int AS n FROM api.ai_consent WHERE user_id = $1", [ana.user]);
    expect(rows.rows[0]?.n).toBe(0);
  });

  it("is the account's own: one account's yes is never in another's standing, and a withdrawal takes only its own", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    expect((await write(backend, ana, "PUT", "/v1/ai-consent", { version: "2026-10-08" })).status).toBe(200);
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({ restricted: false });
    expect((await write(backend, ben, "DELETE", "/v1/ai-consent")).status).toBe(200);
    expect((await read(backend, ana, "/v1/standing")).json).toEqual({ restricted: false, ai_consent: { version: "2026-10-08", at: START } });
  });

  it("takes only a day of the Gregorian calendar written YYYY-MM-DD, never one after today in UTC, with a request proof, and no other member", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    // START is 2026-10-08 at 09:00 UTC.
    for (const version of ["2026-10-09", "9999-12-31", "2026-02-29", "2026-13-01", "2026-1-01", "2026-01-01T00:00", "", 20260101]) {
      const answer = await write(backend, ana, "PUT", "/v1/ai-consent", { version });
      expect([answer.status, answer.json], String(version)).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await write(backend, ana, "PUT", "/v1/ai-consent", { version: "2026-10-08", text: "the disclosure" })).json).toEqual({
      error: "invalid_request",
    });
    const body = '{"version":"2026-10-08"}';
    const unproven = await backend.send({ method: "PUT", target: "/v1/ai-consent", headers: [bearer(ana.token)], body });
    expect([unproven.status, unproven.json]).toEqual([401, { error: "proof_required" }]);
    const unprovenDelete = await backend.send({ method: "DELETE", target: "/v1/ai-consent", headers: [bearer(ana.token)] });
    expect([unprovenDelete.status, unprovenDelete.json]).toEqual([401, { error: "proof_required" }]);
    expect((await read(backend, ana, "/v1/standing")).json).toEqual({ restricted: false });
  });

  it("is never answered for the deployment's review address, so the store's reviewers meet the screen on every device they sign in on", async () => {
    const backend = await started({ reviewLogin: REVIEW });
    const reviewer = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    // the review sign-in is an email address; the record is held as anyone's and never read back for it
    await backend.pool.query("UPDATE api.users SET dev_name = NULL, email = $1 WHERE id = $2", [REVIEW.email, reviewer.user]);
    expect((await write(backend, reviewer, "PUT", "/v1/ai-consent", { version: "2026-10-08" })).json).toEqual({ version: "2026-10-08", at: START });
    expect((await read(backend, reviewer, "/v1/standing")).json).toEqual({ restricted: false });
    expect((await write(backend, ben, "PUT", "/v1/ai-consent", { version: "2026-10-08" })).status).toBe(200);
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({ restricted: false, ai_consent: { version: "2026-10-08", at: START } });
  });
});
