// Rules 113 to 116 against the real backend: reports stored as sent, the day's count, the 90 days, and a notice and log lines that hold none of
// a report's words.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import type { EmailMessage } from "../auth/email.ts";
import type { LogEvent, LogFields } from "../log.ts";
import { bearer, devSignIn, FEEDBACK_TO, json, type SignedIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import { deviceId, enroll } from "../test/fake-requests.ts";
import { emailNotice, FEEDBACK_KEEP_MS, sweepFeedback } from "./feedback.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const DAY_MS = 86_400_000;
const REPLY_WORDS = "Your table at Mesa is booked for eight, under the name Quill.";
const NOTE_WORDS = "Nobody named Quill made that booking.";
const ISSUE_WORDS = "The chat went blank after I opened Settings twice.";
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52);
const BUILD = { platform: "ios", version: "1.0.0", native: "6", os: "26.0", commit: "d113a8dd" };

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"], ...options });
  backends.push(backend);
  return backend;
}

function report(backend: TestBackend, who: SignedIn, body: unknown) {
  return backend.send(json("POST", "/v1/feedback", body, [bearer(who.token)]));
}

const replyReport = (extra: Record<string, unknown> = {}) => ({ kind: "reply", reason: "inaccurate", reply: REPLY_WORDS, ...extra });
const issueReport = (extra: Record<string, unknown> = {}) => ({ kind: "issue", text: ISSUE_WORDS, build: BUILD, ...extra });

async function stored(backend: TestBackend, user: string) {
  const { rows } = await backend.pool.query(
    "SELECT id, kind, reason, reply, note, text, build, category, screenshot, at FROM api.feedback WHERE user_id = $1 ORDER BY at, id",
    [user],
  );
  return rows;
}

describe("post_feedback", () => {
  it("stores a reply's report with its reason, text and note, and answers its id and when it came", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    await enroll(backend, ana, [deviceId(1)]);
    const answer = await report(backend, ana, replyReport({ note: NOTE_WORDS }));
    expect(answer.status).toBe(200);
    expect(answer.json).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), at: START });
    expect(await stored(backend, ana.user)).toEqual([
      {
        id: answer.json?.id,
        kind: "reply",
        reason: "inaccurate",
        reply: REPLY_WORDS,
        note: NOTE_WORDS,
        text: null,
        build: null,
        category: null,
        screenshot: null,
        at: START,
      },
    ]);
  });

  it("stores an issue with the app's build, its category and its screenshot", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    const answer = await report(backend, ana, issueReport({ category: "chat", screenshot: encodeBase64url(PNG) }));
    expect(answer.status).toBe(200);
    const [row] = await stored(backend, ana.user);
    expect(row).toMatchObject({ kind: "issue", reason: null, reply: null, note: null, text: ISSUE_WORDS, build: BUILD, category: "chat" });
    expect(new Uint8Array(row.screenshot)).toEqual(PNG);
  });

  it("takes a report from a person signed in with no account yet, and with no request proof", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    expect((await report(backend, ana, issueReport())).status).toBe(200);
    expect(await stored(backend, ana.user)).toHaveLength(1);
  });

  it("refuses a report without a session's token, and stores it for the token's user only", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    const ben = await devSignIn(backend, "dev-b");
    const bare = await backend.send(json("POST", "/v1/feedback", replyReport()));
    expect([bare.status, bare.json]).toEqual([401, { error: "unauthenticated" }]);
    await report(backend, ben, replyReport());
    expect(await stored(backend, ana.user)).toEqual([]);
    expect(await stored(backend, ben.user)).toHaveLength(1);
  });

  it("refuses a screenshot over its size, a reply over its length and a body over the route's limit, storing nothing", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    const big = new Uint8Array(4_194_305);
    big.set(PNG);
    const shot = await report(backend, ana, issueReport({ screenshot: encodeBase64url(big) }));
    expect([shot.status, shot.json]).toEqual([400, { error: "invalid_request" }]);
    const long = await report(backend, ana, replyReport({ reply: "a".repeat(32_001) }));
    expect([long.status, long.json]).toEqual([400, { error: "invalid_request" }]);
    const huge = await report(backend, ana, issueReport({ text: "a", padding: " ".repeat(6_291_456) }));
    expect([huge.status, huge.json]).toEqual([413, { error: "too_large" }]);
    expect(await stored(backend, ana.user)).toEqual([]);
  });

  it("refuses the 21st report of a UTC day, and takes reports again once the day turns", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    for (let sent = 0; sent < 20; sent += 1) {
      expect((await report(backend, ana, replyReport())).status).toBe(200);
    }
    const limited = await report(backend, ana, issueReport());
    expect([limited.status, limited.json]).toEqual([429, { error: "rate_limited" }]);
    // Another person's day is their own.
    expect((await report(backend, await devSignIn(backend, "dev-b"), replyReport())).status).toBe(200);
    expect(await stored(backend, ana.user)).toHaveLength(20);
    backend.clock.now = START - (START % DAY_MS) + DAY_MS;
    const tomorrow = await devSignIn(backend, "dev-a");
    expect((await report(backend, tomorrow, issueReport())).status).toBe(200);
  });
});

describe("what the team hears of a report", () => {
  it("is its kind, a reply's reason and when it came, by email to the team's address, and no word of it", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    await report(backend, ana, replyReport({ reason: "harmful", note: NOTE_WORDS }));
    await report(backend, ana, issueReport({ category: "settings", screenshot: encodeBase64url(PNG) }));
    await expect.poll(() => backend.logged.filter((line) => line.event === "feedback.notice")).toHaveLength(2);
    expect(backend.emails.map((email) => [email.to, email.subject])).toEqual([
      [FEEDBACK_TO, "Sylo report: a reply, harmful"],
      [FEEDBACK_TO, "Sylo report: an issue"],
    ]);
    expect(backend.emails[0]?.text.split("\n").slice(0, 6)).toEqual([
      "A reply reported as harmful",
      "",
      "It came in at 2026-10-08 09:00:00 UTC.",
      "",
      "Read it where the backend keeps reports: docs/ops/feedback.md in the repository says how.",
      "",
    ]);
    expect(backend.logged.filter((line) => line.event === "feedback.received").map((line) => line.fields)).toEqual([
      { kind: "reply", reason: "harmful", note: true, screenshot: false },
      { kind: "issue", reason: undefined, note: false, screenshot: true },
    ]);
    // Every log line holds none of it; the request's own line names the user, as each request line does, and nothing else of the report's does.
    const logged = JSON.stringify(backend.logged);
    for (const words of [REPLY_WORDS, NOTE_WORDS, ISSUE_WORDS, "Quill", "Mesa", "Settings twice", '"settings"', BUILD.commit, '"26.0"']) {
      expect(logged.includes(words), words).toBe(false);
    }
    const heard = JSON.stringify([backend.emails, backend.logged.filter((line) => line.event.startsWith("feedback."))]);
    for (const words of [REPLY_WORDS, NOTE_WORDS, ISSUE_WORDS, "Quill", "settings", BUILD.commit, ana.user]) {
      expect(heard.includes(words), words).toBe(false);
    }
  });

  it("is the log line alone where no address is set, and a notice that fails leaves the report stored", async () => {
    const quiet = await started({ email: false });
    const ana = await devSignIn(quiet, "dev-a");
    expect((await report(quiet, ana, replyReport())).status).toBe(200);
    expect(quiet.emails).toEqual([]);
    expect(quiet.logged.map((line) => line.event)).toContain("feedback.received");

    const failing = await started({ emailOutcome: "refused" });
    const ben = await devSignIn(failing, "dev-b");
    expect((await report(failing, ben, replyReport())).status).toBe(200);
    await expect.poll(() => failing.logged.find((line) => line.event === "feedback.notice")?.fields).toEqual({ kind: "reply", outcome: "refused" });
    expect(await stored(failing, ben.user)).toHaveLength(1);
  });

  it("is one email to every address the deployment names, with one log line of its outcome that names none of them", async () => {
    const sent: EmailMessage[] = [];
    const logged: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
    const log = { event: (event: LogEvent, fields: LogFields = {}) => logged.push({ event, fields }) };
    const team = ["ana@example.com", "ben@example.com", "cy@example.com"];
    const sender = {
      send: async (message: EmailMessage) => {
        sent.push(message);
        return "sent" as const;
      },
    };
    const notice = emailNotice(sender, team, log);
    notice({ kind: "reply", reason: "offensive", at: START });
    await expect.poll(() => logged).toEqual([{ event: "feedback.notice", fields: { kind: "reply", outcome: "sent" } }]);
    expect(sent.map((email) => [email.to, email.subject])).toEqual([[team, "Sylo report: a reply, offensive"]]);
    expect(JSON.stringify(logged)).not.toMatch(/@example\.com/);
  });
});

describe("how long a report is kept", () => {
  it("is 90 days from when it came, and no longer than its user", async () => {
    const backend = await started();
    const ana = await devSignIn(backend, "dev-a");
    const ben = await devSignIn(backend, "dev-b");
    await report(backend, ana, replyReport());
    await report(backend, ben, replyReport());
    expect(await sweepFeedback(backend.pool, START + FEEDBACK_KEEP_MS)).toBe(0);
    await backend.pool.query("DELETE FROM api.sessions WHERE user_id = $1", [ben.user]);
    await backend.pool.query("DELETE FROM api.users WHERE id = $1", [ben.user]);
    expect(await stored(backend, ben.user)).toEqual([]);
    expect(await sweepFeedback(backend.pool, START + FEEDBACK_KEEP_MS + 1)).toBe(1);
    expect(await stored(backend, ana.user)).toEqual([]);
  });
});
