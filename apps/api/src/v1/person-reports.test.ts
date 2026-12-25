// Rules 113 to 116 and 179 for a person report, against the real backend: what a report carries and its sizes (its evidence is evidence.test.ts's), the reporter's own account, the account it needs, the day's 20 shared with every report, repeats folded up to
// 50 entries, reports by different people kept apart, and a notice and log lines that name neither the reporter, the account nor the note.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, FEEDBACK_TO, json, START, startBackend, type TestBackend } from "../test/backend.ts";
import { act, person, personReport, renewed, report, reportsOf, review } from "../test/people.ts";
import { PERSON_REPORT_KEEP_MS, sweepPersonReports } from "./person-reports.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const DAY_MS = 86_400_000;
const NOTE = "They kept sending me the same message after I said stop.";

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c", "dev-d"], ...options });
  backends.push(backend);
  return backend;
}

async function entries(backend: TestBackend, reporter: string) {
  const { rows } = await backend.pool.query(
    "SELECT e.report, e.target, e.reason, e.note, e.at FROM api.person_report_entries e WHERE e.user_id = $1 ORDER BY e.at, e.ctid",
    [reporter],
  );
  return rows;
}

describe("a person report", () => {
  it("is stored with its target, reason, account and note, and answers its id and when it came", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const answer = await report(backend, ana, personReport(ben, { note: NOTE }));
    expect([answer.status, answer.json]).toEqual([200, { id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), at: START }]);
    const { rows } = await backend.pool.query("SELECT id, account, opened, newest, closed FROM api.person_reports WHERE user_id = $1", [ana.user]);
    expect(rows).toEqual([{ id: answer.json?.id, account: Buffer.from(ben.account), opened: START, newest: START, closed: null }]);
    expect(await entries(backend, ana.user)).toEqual([{ report: answer.json?.id, target: "person", reason: "harassment", note: NOTE, at: START }]);
    // A person report is not a report to the team's table: nothing of it is there.
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.feedback")).rows[0].n).toBe(0);
  });

  it("carries only what the reporter wrote unless they okayed evidence: evidence_not_yet is no longer answered (rule 208)", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    // What was reserved is read as any member is: not 1 to 21 items, or no okay beside it, is `invalid_request`. evidence.test.ts has the rest.
    for (const evidence of [[], {}, "x", null, [{ items: ["a"] }]]) {
      const answer = await report(backend, ana, personReport(ben, { evidence, okay: true }));
      expect([answer.status, answer.json]).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await report(backend, ana, personReport(ben, { evidence: [], reason: "rude", extra: 1 }))).json).toEqual({ error: "invalid_request" });
    // Strict JSON comes first: a body that isn't is malformed, evidence or not.
    const malformed = await backend.send({
      method: "POST",
      target: "/v1/feedback",
      headers: [bearer(ana.token)],
      body: '{"kind":"person","evidence":1,"evidence":2}',
    });
    expect(malformed.json).toEqual({ error: "malformed" });
    // On a reply's report, `evidence` is a member the kind doesn't list, as any other (rule 5).
    expect((await report(backend, ana, { kind: "reply", reason: "other", reply: "Hi", evidence: [] })).json).toEqual({ error: "invalid_request" });
    expect(await entries(backend, ana.user)).toEqual([]);
  });

  it("holds a note of 1 to 1000 code points without U+0000, every target and reason, and refuses anything else", async () => {
    const backend = await started({ feedbackPerDay: 100 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const accepted = [
      { note: "😀".repeat(1000) },
      { note: "a" },
      ...["person", "request", "ask", "group", "group_message"].map((target) => ({ target })),
      ...["spam", "harassment", "hate", "sexual", "violence", "self_harm", "impersonation", "other"].map((reason) => ({ reason })),
    ];
    for (const extra of accepted) {
      expect((await report(backend, ana, personReport(ben, extra))).status, JSON.stringify(extra).slice(0, 40)).toBe(200);
    }
    const refused = [
      { note: "😀".repeat(1001) },
      { note: "" },
      { note: "stop\u0000" },
      { target: "message" },
      { reason: "rude" },
      { account: encodeBase64url(new Uint8Array(31)) },
      { account: encodeBase64url(new Uint8Array(33)) },
      { account: `${ben.id}=` },
      { text: "words" },
    ];
    for (const extra of refused) {
      const answer = await report(backend, ana, personReport(ben, extra));
      expect([answer.status, answer.json], JSON.stringify(extra).slice(0, 40)).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await report(backend, ana, { kind: "person", target: "person", reason: "spam" })).json).toEqual({ error: "invalid_request" });
  });

  it("refuses the reporter's own account, and needs an account, where a reply's report needs none", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    expect((await report(backend, ana, personReport(ana))).json).toEqual({ error: "own_account" });
    const fresh = await devSignIn(backend, "dev-c");
    const noAccount = await backend.send(json("POST", "/v1/feedback", personReport(ana), [bearer(fresh.token)]));
    expect([noAccount.status, noAccount.json]).toEqual([409, { error: "no_bundle" }]);
    // A body its schema refuses is refused before the account is looked for (rule 10, step 9 before step 10).
    expect((await backend.send(json("POST", "/v1/feedback", personReport(ana, { evidence: [] }), [bearer(fresh.token)]))).json).toEqual({
      error: "invalid_request",
    });
    const reply = await backend.send(json("POST", "/v1/feedback", { kind: "reply", reason: "other", reply: "Hi" }, [bearer(fresh.token)]));
    expect(reply.status).toBe(200);
  });
});

describe("the day's 20", () => {
  it("counts person reports with every other report, folded repeats among them, and takes them again once the day turns", async () => {
    const backend = await started();
    let ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    expect((await report(backend, ana, { kind: "reply", reason: "other", reply: "Hi" })).status).toBe(200);
    for (let sent = 1; sent < 20; sent += 1) {
      expect((await report(backend, ana, personReport(sent % 2 === 0 ? ben : cy))).status).toBe(200);
    }
    const refused = await report(backend, ana, personReport(ben));
    expect([refused.status, refused.json]).toEqual([429, { error: "rate_limited" }]);
    expect((await report(backend, ana, { kind: "reply", reason: "other", reply: "Hi" })).json).toEqual({ error: "rate_limited" });
    backend.clock.now = START - (START % DAY_MS) + DAY_MS;
    ana = await renewed(backend, ana);
    expect((await report(backend, ana, personReport(ben))).status).toBe(200);
  });
});

describe("repeats", () => {
  it("fold into the reporter's open report about the account as entries, each with its own target, reason, note and time", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const first = await report(backend, ana, personReport(ben));
    backend.clock.now += 60_000;
    const second = await report(backend, ana, personReport(ben, { target: "request", reason: "spam", note: NOTE }));
    expect(second.json).toEqual({ id: first.json?.id, at: START + 60_000 });
    expect(await entries(backend, ana.user)).toEqual([
      { report: first.json?.id, target: "person", reason: "harassment", note: null, at: START },
      { report: first.json?.id, target: "request", reason: "spam", note: NOTE, at: START + 60_000 },
    ]);
    const { rows } = await backend.pool.query("SELECT opened, newest FROM api.person_reports WHERE id = $1", [first.json?.id]);
    expect(rows).toEqual([{ opened: START, newest: START + 60_000 }]);
  });

  it("stay apart across reporters and across accounts, and start a new report once the open one is closed", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    const anaOfBen = await report(backend, ana, personReport(ben));
    const cyOfBen = await report(backend, cy, personReport(ben));
    const anaOfCy = await report(backend, ana, personReport(cy));
    expect(new Set([anaOfBen.json?.id, cyOfBen.json?.id, anaOfCy.json?.id]).size).toBe(3);
    expect((await act(backend, String(anaOfBen.json?.id), "dismiss")).status).toBe(200);
    const after = await report(backend, ana, personReport(ben));
    expect(after.json?.id).not.toBe(anaOfBen.json?.id);
    // An escalated report is still open, so a repeat folds into it.
    expect((await act(backend, String(after.json?.id), "escalate")).status).toBe(200);
    expect((await report(backend, ana, personReport(ben))).json?.id).toBe(after.json?.id);
  });

  it("past a report's 50 entries are still counted and answered with the report's id, and add nothing", async () => {
    const backend = await started({ feedbackPerDay: 60 });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const ids = new Set<unknown>();
    for (let sent = 0; sent < 52; sent += 1) {
      const answer = await report(backend, ana, personReport(ben, { note: `entry ${sent}` }));
      expect(answer.status).toBe(200);
      ids.add(answer.json?.id);
      backend.clock.now += 1000;
    }
    expect(ids.size).toBe(1);
    const queue = await review(backend, "GET", "/v1/ops/reports");
    const listed = reportsOf(queue)[0]?.entries ?? [];
    expect(listed).toHaveLength(50);
    expect(listed.at(-1)?.note).toBe("entry 49");
    const held = await entries(backend, ana.user);
    expect(held).toHaveLength(52);
    expect(held.slice(50)).toEqual([0, 1].map((index) => ({ report: [...ids][0], target: null, reason: null, note: null, at: START + (50 + index) * 1000 })));
    const { rows } = await backend.pool.query("SELECT newest FROM api.person_reports WHERE user_id = $1", [ana.user]);
    expect(rows).toEqual([{ newest: START + 49_000 }]);
    // They count toward the day: 52 sent, so 8 more and then none.
    for (let sent = 0; sent < 8; sent += 1) {
      expect((await report(backend, ana, personReport(ben))).status).toBe(200);
    }
    expect((await report(backend, ana, personReport(ben))).json).toEqual({ error: "rate_limited" });
  });
});

describe("what the team hears of a person report", () => {
  it("is its target, its reason and when it came: no reporter, no account and no note, in the email or the log", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const sentBefore = backend.emails.length;
    expect((await report(backend, ana, personReport(ben, { target: "group_message", reason: "self_harm", note: NOTE }))).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const mail = backend.emails.slice(sentBefore);
    expect(mail).toHaveLength(1);
    expect(mail[0]?.to).toBe(FEEDBACK_TO);
    expect(mail[0]?.subject).toBe("Sylo report: a person, self_harm");
    expect(mail[0]?.text).toContain("A report about a person (group message) for self harm\n\nIt came in at 2026-10-08 09:00:00 UTC.");
    // Request lines name the user who sent them, as every request line does (rule 116); nothing names the reported account or the note.
    const words = JSON.stringify({ mail, logged: backend.logged });
    for (const secret of [NOTE, ben.id, ana.id]) {
      expect(words).not.toContain(secret);
    }
    expect(backend.logged.find((line) => line.event === "feedback.received")?.fields).toEqual({
      kind: "person",
      target: "group_message",
      reason: "self_harm",
      note: true,
    });
  });

  it("links to the list the report is on where the deployment has a review page, and names no report", async () => {
    const queue = "https://review.example.com/";
    const backend = await started({ reviewPage: queue });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const sent = await report(backend, ana, personReport(ben, { note: NOTE }));
    expect(sent.status).toBe(200);
    expect((await report(backend, ana, { kind: "reply", reason: "harmful", reply: "A reply." })).status).toBe(200);
    await expect.poll(() => backend.emails.length).toBe(2);
    const [personMail, replyMail] = backend.emails;
    expect(personMail?.text.split("\n").slice(0, 5)).toEqual([
      "A report about a person (person) for harassment",
      "",
      "It came in at 2026-10-08 09:00:00 UTC.",
      "",
      `Open the review queue: ${queue}`,
    ]);
    expect(personMail?.html).toContain(`href="${queue}"`);
    expect(personMail?.html).toContain(">Open the review queue</a>");
    expect(JSON.stringify(personMail)).not.toContain(String(sent.json?.id));
    expect(replyMail?.text).toContain(`Open the reports to the team: ${queue}feedback\n`);
    expect(replyMail?.text).not.toContain("Read it where the backend keeps reports");
    const plain = await started();
    const cy = await person(plain, "dev-c");
    expect((await report(plain, cy, personReport(ana))).status).toBe(200);
    await expect.poll(() => plain.emails.length).toBe(1);
    expect(plain.emails[0]?.text).not.toContain("review queue");
  });
});

describe("how long a person report is kept", () => {
  it("is 90 days from its newest entry, whatever was done with it, and no longer than its reporter", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const first = await report(backend, ana, personReport(ben));
    backend.clock.now += 10 * DAY_MS;
    const fresh = await renewed(backend, ana);
    expect((await report(backend, fresh, personReport(ben))).json?.id).toBe(first.json?.id);
    expect((await act(backend, String(first.json?.id), "dismiss")).status).toBe(200);
    const newest = backend.clock.now;
    expect(await sweepPersonReports(backend.pool, newest + PERSON_REPORT_KEEP_MS)).toBe(0);
    expect(await sweepPersonReports(backend.pool, newest + PERSON_REPORT_KEEP_MS + 1)).toBe(1);
    expect(await entries(backend, ana.user)).toEqual([]);
  });
});
