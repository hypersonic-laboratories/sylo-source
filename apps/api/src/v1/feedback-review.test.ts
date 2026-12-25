// Rule 241 against the real backend: the review page's routes for the reports to the team. Only the page's own key reaches them; the list holds
// no word of a report; each read is recorded and logged with who read which report, and nothing it says; one is marked handled once; and an
// answer is one email however often its form is sent, with how the send ended kept as it was.
import { randomBytes } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, emailSignIn, json, type SignedIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import { serviceRequest } from "../test/fake-requests.ts";
import { NO_ACCOUNT, personReport, person as personWithAccount, READER, report as reportPerson, review } from "../test/people.ts";
import { FEEDBACK_KEEP_MS, sweepFeedback } from "./feedback.ts";
import { SETTLED_BY_MS } from "./feedback-review.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const LIST = "/v1/ops/feedback";
const REVIEWER = "reviewer@example.com";
const OTHER = "second@example.com";
const ANA = "ana@example.com";
const REPLY_WORDS = "Your table at Mesa is booked for eight, under the name Quill.";
const NOTE_WORDS = "Nobody named Quill made that booking.";
const ISSUE_WORDS = "The chat went blank after I opened Settings twice.";
const ANSWER_WORDS = "Thank you for telling us.\n\nWe found the <cause> & fixed it.\nUpdate the app to get it.";
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52);
const BUILD = { platform: "ios", version: "1.0.0", native: "6", os: "26.0", commit: "d113a8dd" };
const REPLY = { kind: "reply", reason: "inaccurate", reply: REPLY_WORDS, note: NOTE_WORDS };
const ISSUE = { kind: "issue", text: ISSUE_WORDS, build: BUILD, category: "chat", screenshot: encodeBase64url(PNG) };

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"], ...options });
  backends.push(backend);
  return backend;
}

async function report(backend: TestBackend, who: SignedIn, body: unknown): Promise<string> {
  const answer = await backend.send(json("POST", "/v1/feedback", body, [bearer(who.token)]));
  expect(answer.status).toBe(200);
  return String(answer.json?.id);
}

/** Ana signed in by email, with the emails so far (her code) and the notices of the reports she then sends left out of what a test counts. */
async function ana(backend: TestBackend): Promise<SignedIn> {
  return emailSignIn(backend, ANA);
}

const toAna = (backend: TestBackend) => backend.emails.filter((email) => email.to === ANA).slice(1);
const formId = () => encodeBase64url(randomBytes(16));
const open = (backend: TestBackend, id: string, reader = READER) => review(backend, "GET", `${LIST}/${id}?reviewer=${reader}`);
const handle = (backend: TestBackend, id: string, reviewer = REVIEWER) => review(backend, "POST", `${LIST}/${id}/handled`, { reviewer });
const reply = (backend: TestBackend, id: string, form: string, text = ANSWER_WORDS, reviewer = REVIEWER) =>
  review(backend, "POST", `${LIST}/${id}/answers`, { id: form, text, reviewer });
const count = async (backend: TestBackend, table: string) => (await backend.pool.query(`SELECT count(*)::int AS n FROM api.${table}`)).rows[0].n as number;
const answersIn = async (backend: TestBackend, id: string) => (await open(backend, id)).json?.answers as readonly Record<string, unknown>[];

describe("who reaches the reports to the team (rules 180 and 241)", () => {
  const routes = (id: string) =>
    [
      ["GET", LIST, undefined],
      ["GET", `${LIST}/${id}?reviewer=${READER}`, undefined],
      ["POST", `${LIST}/${id}/handled`, { reviewer: REVIEWER }],
      ["POST", `${LIST}/${id}/answers`, { id: formId(), text: "Hello.", reviewer: REVIEWER }],
    ] as const;

  it("is the review page's key alone: no person's session, no other service's key, no bare request, and no key naming an account", async () => {
    const backend = await started();
    const person = await ana(backend);
    const id = await report(backend, person, REPLY);
    for (const [method, target, body] of routes(id)) {
      const bare = { method, target, ...(body === undefined ? {} : { headers: [["content-type", "application/json"]] as const, body: JSON.stringify(body) }) };
      expect((await backend.send(bare)).status, `${method} ${target} bare`).toBe(401);
      const app = await backend.send({ ...bare, headers: [...(bare.headers ?? []), bearer(person.token)] });
      expect([app.status, app.json], `${method} ${target} app`).toEqual([403, { error: "caller_not_allowed" }]);
      for (const key of ["edge-1", "keyrelease-1", "slack"]) {
        const other = await review(backend, method, target, body, { key });
        expect([other.status, other.json], `${method} ${target} ${key}`).toEqual([403, { error: "caller_not_allowed" }]);
      }
      const named = await review(backend, method, target, body, { account: new Uint8Array(32).fill(7) });
      expect([named.status, named.json], `${method} ${target} named`).toEqual([403, { error: "caller_not_allowed" }]);
      const forged = await backend.send(
        serviceRequest(
          backend,
          { method, target, account: NO_ACCOUNT, key: "review", ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
          () => new Uint8Array(64),
        ),
      );
      expect([forged.status, forged.json], `${method} ${target} forged`).toEqual([401, { error: "bad_signature" }]);
    }
    expect(await count(backend, "feedback_reads")).toBe(0);
    expect(toAna(backend)).toEqual([]);
  });

  it("is nobody where the deployment holds no review key", async () => {
    const backend = await started({ reviewKeys: false });
    const id = await report(backend, await ana(backend), REPLY);
    for (const [method, target, body] of routes(id)) {
      expect((await review(backend, method, target, body)).json, target).toEqual({ error: "caller_not_allowed" });
    }
  });

  it("must say who is reading, handling or answering", async () => {
    const backend = await started();
    const id = await report(backend, await ana(backend), REPLY);
    for (const [method, target, body] of [
      ["GET", `${LIST}/${id}`, undefined],
      ["GET", `${LIST}/${id}?reviewer=${encodeBase64url(new TextEncoder().encode("a"))}`, undefined],
      ["POST", `${LIST}/${id}/handled`, {}],
      ["POST", `${LIST}/${id}/answers`, { id: formId(), text: "Hello." }],
      ["POST", `${LIST}/${id}/answers`, { id: "short", text: "Hello.", reviewer: REVIEWER }],
      ["POST", `${LIST}/${id}/answers`, { id: formId(), text: "", reviewer: REVIEWER }],
      ["POST", `${LIST}/${id}/answers`, { id: formId(), text: "x".repeat(4001), reviewer: REVIEWER }],
    ] as const) {
      const answer = await review(backend, method, target, body);
      expect([answer.status, answer.json], `${method} ${target}`).toEqual([400, { error: "invalid_request" }]);
    }
    expect(await count(backend, "feedback_reads")).toBe(0);
  });
});

describe("list_feedback (rule 241)", () => {
  it("lists what is not handled, oldest first and a page at a time, with no word of any report, and records no read", async () => {
    const backend = await started();
    const person = await ana(backend);
    const first = await report(backend, person, REPLY);
    backend.clock.now += 1000;
    const second = await report(backend, person, ISSUE);
    const listed = await review(backend, "GET", LIST);
    expect(listed.json).toEqual({
      reports: [
        { id: first, kind: "reply", reason: "inaccurate", at: START, note: true, screenshot: false, answers: 0 },
        { id: second, kind: "issue", category: "chat", at: START + 1000, note: false, screenshot: true, answers: 0 },
      ],
    });
    const page = await review(backend, "GET", `${LIST}?limit=1`);
    expect(page.json).toMatchObject({ reports: [{ id: first }], next: first });
    expect((await review(backend, "GET", `${LIST}?limit=1&after=${first}`)).json).toMatchObject({ reports: [{ id: second }] });
    expect(await count(backend, "feedback_reads")).toBe(0);
  });

  it("keeps the handled ones on a list of their own, newest first, with who handled each", async () => {
    const backend = await started();
    const person = await ana(backend);
    const first = await report(backend, person, REPLY);
    backend.clock.now += 1000;
    const second = await report(backend, person, ISSUE);
    await handle(backend, first);
    await handle(backend, second, OTHER);
    expect((await review(backend, "GET", LIST)).json).toEqual({ reports: [] });
    const handled = await review(backend, "GET", `${LIST}?show=handled&limit=1`);
    expect(handled.json).toMatchObject({ reports: [{ id: second, handled: { reviewer: OTHER, at: START + 1000 } }], next: second });
    expect((await review(backend, "GET", `${LIST}?show=handled&after=${second}`)).json).toMatchObject({ reports: [{ id: first }] });
    expect((await review(backend, "GET", `${LIST}?show=all`)).json).toEqual({ error: "invalid_request" });
  });
});

describe("get_feedback (rule 241)", () => {
  it("answers a reply's report and an issue whole, and nothing of whose they are", async () => {
    const backend = await started();
    const person = await ana(backend);
    const about = await report(backend, person, REPLY);
    const issue = await report(backend, person, ISSUE);
    const read = await open(backend, about);
    expect(read.json).toEqual({
      id: about,
      kind: "reply",
      reason: "inaccurate",
      reply: REPLY_WORDS,
      note: NOTE_WORDS,
      at: START,
      answerable: true,
      answers: [],
    });
    expect((await open(backend, issue)).json).toEqual({
      id: issue,
      kind: "issue",
      text: ISSUE_WORDS,
      build: BUILD,
      category: "chat",
      screenshot: encodeBase64url(PNG),
      at: START,
      answerable: true,
      answers: [],
    });
    const said = Buffer.from(read.body).toString();
    expect([said.includes(person.user), said.includes(ANA)]).toEqual([false, false]);
  });

  it("records and logs each read, with who read which report and when, and no word of it", async () => {
    const backend = await started();
    const person = await ana(backend);
    const id = await report(backend, person, REPLY);
    const issue = await report(backend, person, ISSUE);
    await open(backend, id);
    backend.clock.now += 5000;
    await open(backend, id, encodeBase64url(new TextEncoder().encode(OTHER)));
    await open(backend, issue);
    const { rows } = await backend.pool.query("SELECT report, reviewer, at FROM api.feedback_reads ORDER BY at, ctid");
    expect(rows).toEqual([
      { report: id, reviewer: REVIEWER, at: START },
      { report: id, reviewer: OTHER, at: START + 5000 },
      { report: issue, reviewer: REVIEWER, at: START + 5000 },
    ]);
    expect(backend.logged.filter((line) => line.event === "feedback.read").map((line) => line.fields)).toEqual(rows);
    // Handling and answering say no more than that either.
    await handle(backend, id);
    await reply(backend, id, formId());
    const logged = JSON.stringify(backend.logged);
    for (const words of [REPLY_WORDS, NOTE_WORDS, ISSUE_WORDS, "Quill", "Mesa", "Settings twice", "Thank you", "<cause>", BUILD.commit, '"chat"', ANA]) {
      expect(logged.includes(words), words).toBe(false);
    }
  });

  it("serves nothing of a report, and logs no read, when the read can't be recorded", async () => {
    const backend = await started();
    const id = await report(backend, await ana(backend), REPLY);
    await backend.pool.query("ALTER TABLE api.feedback_reads ADD CONSTRAINT nothing_read CHECK (false)");
    const read = await open(backend, id);
    expect([read.status, read.json]).toEqual([500, { error: "internal" }]);
    expect(backend.logged.filter((line) => line.event === "feedback.read")).toEqual([]);
  });

  it("is report_not_found for a report that isn't kept, and records no read of it; a person report's id is none of these", async () => {
    const backend = await started();
    const missing = await open(backend, formId());
    expect([missing.status, missing.json]).toEqual([404, { error: "report_not_found" }]);
    expect((await handle(backend, formId())).json).toEqual({ error: "report_not_found" });
    expect((await reply(backend, formId(), formId())).json).toEqual({ error: "report_not_found" });
    const about = await reportPerson(backend, await personWithAccount(backend, "dev-a"), personReport(await personWithAccount(backend, "dev-b")));
    expect(about.status).toBe(200);
    expect((await open(backend, String(about.json?.id))).json).toEqual({ error: "report_not_found" });
    expect(await count(backend, "feedback_reads")).toBe(0);
    expect(backend.logged.filter((line) => line.event === "feedback.read")).toEqual([]);
  });
});

describe("post_feedback_handled (rule 241)", () => {
  it("marks a report handled once, and answers whoever marks it again with who did first", async () => {
    const backend = await started();
    const id = await report(backend, await ana(backend), REPLY);
    const handled = { id, handled: { reviewer: REVIEWER, at: START } };
    expect((await handle(backend, id)).json).toEqual(handled);
    backend.clock.now += 1000;
    expect((await handle(backend, id, OTHER)).json).toEqual(handled);
    expect((await open(backend, id)).json).toMatchObject({ handled: { reviewer: REVIEWER, at: START } });
    expect(backend.logged.filter((line) => line.event === "feedback.handled").map((line) => line.fields)).toEqual([
      { report: id, reviewer: REVIEWER, at: START },
    ]);
  });
});

describe("post_feedback_answer (rule 241)", () => {
  it("emails the person the reviewer's words on Sylo's layout, escaped and in their language, with none of the report's, and keeps the answer", async () => {
    const backend = await started();
    const person = await ana(backend);
    await backend.pool.query("UPDATE api.users SET lang = 'es' WHERE id = $1", [person.user]);
    const id = await report(backend, person, REPLY);
    const form = formId();
    const sent = await reply(backend, id, form);
    expect(sent.json).toEqual({ id: form, at: START, outcome: "sent" });
    const [email, ...more] = toAna(backend);
    expect(more).toEqual([]);
    // The sender may not try it again when nobody knows whether it went; every other email it still may.
    expect(backend.emails.filter((each) => each.once === true)).toEqual([email]);
    expect(email?.subject).toBe("Una respuesta del equipo de Sylo");
    expect(email?.html).toContain('<html lang="es"');
    expect(email?.html).toContain("We found the &lt;cause&gt; &amp; fixed it.");
    expect(email?.html).not.toContain("<cause>");
    // Each line the reviewer wrote is a paragraph, so none runs into the next.
    expect(email?.text).toContain("Thank you for telling us.\n\nWe found the <cause> & fixed it.\n\nUpdate the app to get it.\n");
    const whole = JSON.stringify([email?.subject, email?.text, email?.html]);
    for (const words of [REPLY_WORDS, NOTE_WORDS, "Quill", REVIEWER, id, form]) {
      expect(whole.includes(words), words).toBe(false);
    }
    expect(await answersIn(backend, id)).toEqual([{ id: form, text: ANSWER_WORDS, reviewer: REVIEWER, at: START, outcome: "sent" }]);
    expect((await review(backend, "GET", LIST)).json).toMatchObject({ reports: [{ id, answers: 1 }] });
    expect(backend.logged.filter((line) => line.event === "feedback.answered").map((line) => line.fields)).toEqual([
      { report: id, reviewer: REVIEWER, at: START, outcome: "sent" },
    ]);
  });

  it("sends one email for one form, sent twice at once or again later, and answers each with how it ended", async () => {
    const backend = await started();
    const id = await report(backend, await ana(backend), ISSUE);
    const form = formId();
    const twice = await Promise.all([reply(backend, id, form), reply(backend, id, form)]);
    expect(twice.map((answer) => answer.status)).toEqual([200, 200]);
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome: "sent" });
    expect(toAna(backend)).toHaveLength(1);
    expect(await count(backend, "feedback_answers")).toBe(1);
    // The same form with other words, or for another report, is not the same answer, and sends nothing.
    const changed = await reply(backend, id, form, "Something else.");
    expect([changed.status, changed.json]).toEqual([409, { error: "id_reused" }]);
    const another = await report(backend, await emailSignIn(backend, "ben@example.com"), ISSUE);
    expect((await reply(backend, another, form)).json).toEqual({ error: "id_reused" });
    expect(backend.emails.filter((email) => email.to === "ben@example.com")).toHaveLength(1);
    // A new form is a new answer.
    expect((await reply(backend, id, formId(), "One more thing.")).json).toMatchObject({ outcome: "sent" });
    expect(toAna(backend)).toHaveLength(2);
  });

  it("is `sending` while its send has not ended, and `unknown` once it can't still be on its way, with no second email", async () => {
    const backend = await started();
    const id = await report(backend, await ana(backend), REPLY);
    backend.sending.outcome = "never";
    const form = formId();
    // The first request waits on a send that never ends, as one whose process stopped would leave it.
    const first = reply(backend, id, form).catch(() => undefined);
    await expect.poll(() => count(backend, "feedback_answers")).toBe(1);
    backend.sending.outcome = "sent";
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome: "sending" });
    backend.clock.now += SETTLED_BY_MS;
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome: "unknown" });
    expect(await answersIn(backend, id)).toMatchObject([{ id: form, outcome: "unknown" }]);
    expect(toAna(backend)).toEqual([]);
    await backends.pop()?.close();
    await first;
  });

  it.each(["refused", "unknown"] as const)("keeps a send that ended %s as that, and a new form can send again", async (outcome) => {
    const backend = await started();
    const id = await report(backend, await ana(backend), REPLY);
    backend.sending.outcome = outcome;
    const form = formId();
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome });
    backend.sending.outcome = "sent";
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome });
    expect(toAna(backend)).toEqual([]);
    backend.clock.now += 1;
    expect((await reply(backend, id, formId())).json).toMatchObject({ outcome: "sent" });
    expect((await answersIn(backend, id)).map((answer) => answer.outcome)).toEqual([outcome, "sent"]);
  });

  it("says how the email ended when that can't be stored, and then that it may have gone, with no second email", async () => {
    const backend = await started();
    const id = await report(backend, await ana(backend), REPLY);
    await backend.pool.query("ALTER TABLE api.feedback_answers ADD CONSTRAINT nothing_ends CHECK (outcome IS NULL)");
    const form = formId();
    const sent = await reply(backend, id, form);
    expect([sent.status, sent.json]).toEqual([200, { id: form, at: START, outcome: "sent" }]);
    expect(backend.logged.filter((line) => line.event === "feedback.answered").map((line) => line.fields)).toEqual([
      { report: id, reviewer: REVIEWER, at: START, outcome: "sent", stored: false },
    ]);
    backend.clock.now += SETTLED_BY_MS;
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome: "unknown" });
    expect(await answersIn(backend, id)).toMatchObject([{ id: form, outcome: "unknown" }]);
    expect(toAna(backend)).toHaveLength(1);
  });

  it("sends nothing to the review sign-in's own address, which is the store reviewers'", async () => {
    const backend = await started({ reviewLogin: { email: ANA, code: "424242" } });
    const who = await devSignIn(backend, "dev-a");
    await backend.pool.query("UPDATE api.users SET email = $2, dev_name = NULL WHERE id = $1", [who.user, ANA]);
    const id = await report(backend, who, REPLY);
    expect((await open(backend, id)).json).toMatchObject({ answerable: false });
    const form = formId();
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome: "no_address" });
    expect(backend.emails.filter((email) => email.to === ANA)).toEqual([]);
    expect(await count(backend, "feedback_answers")).toBe(0);
  });

  it("says when there is nowhere to send it, and keeps nothing as sent: a person with no address, and a backend with no email", async () => {
    const backend = await started();
    const id = await report(backend, await devSignIn(backend, "dev-a"), REPLY);
    expect((await open(backend, id)).json).toMatchObject({ answerable: false });
    const form = formId();
    expect((await reply(backend, id, form)).json).toEqual({ id: form, at: START, outcome: "no_address" });
    const quiet = await started({ email: false });
    const person = await devSignIn(quiet, "dev-a");
    await quiet.pool.query("UPDATE api.users SET email = $2, dev_name = NULL WHERE id = $1", [person.user, ANA]);
    const other = await report(quiet, person, REPLY);
    expect((await open(quiet, other)).json).toMatchObject({ answerable: false });
    expect((await reply(quiet, other, form)).json).toEqual({ id: form, at: START, outcome: "off" });
    expect([await count(backend, "feedback_answers"), await count(quiet, "feedback_answers")]).toEqual([0, 0]);
  });
});

describe("how long what staff did is kept", () => {
  it("goes with the report: with its user's purge, and 90 days after it came", async () => {
    const backend = await started();
    const person = await ana(backend);
    const id = await report(backend, person, REPLY);
    const ben = await devSignIn(backend, "dev-b");
    const other = await report(backend, ben, REPLY);
    await open(backend, id);
    await open(backend, other);
    await handle(backend, id);
    await reply(backend, id, formId());
    expect([await count(backend, "feedback_reads"), await count(backend, "feedback_answers")]).toEqual([2, 1]);
    await backend.pool.query(
      "INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, '\\x01', '\\x00000000000000000000000000000001', $2, $2)",
      [person.user, backend.clock.now],
    );
    expect((await backend.purge()).purged).toBe(1);
    expect((await backend.pool.query("SELECT report FROM api.feedback_reads")).rows).toEqual([{ report: other }]);
    expect(await count(backend, "feedback_answers")).toBe(0);
    expect(await sweepFeedback(backend.pool, START + FEEDBACK_KEEP_MS + 1)).toBe(1);
    expect(await count(backend, "feedback_reads")).toBe(0);
  });
});
