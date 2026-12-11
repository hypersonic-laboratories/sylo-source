// Rules 180 to 183 and 189 against the real backend: the review page as a caller of its own, the queue, each action and its resolution record,
// the `review` notification, lifting a restriction, and the records outlasting the purge of either account for their year (rules 115 and 123).
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { sweepPeople } from "../backend.ts";
import type { NotifyKind, PushResult, PushSender, PushSenders, PushTarget } from "../push/notifications.ts";
import { bearer, START, startBackend, type TestBackend } from "../test/backend.ts";
import { appWrite, serviceRequest } from "../test/fake-requests.ts";
import { act, NO_ACCOUNT, type Person, person, personReport, read, report, reportsOf, review, rowsOf } from "../test/people.ts";
import { REVIEW_RECORD_KEEP_MS } from "./review.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const DAY_MS = 86_400_000;
const REVIEWER = "reviewer@example.com";
const QUEUE = "/v1/ops/reports";

class KeptSender implements PushSender {
  readonly sent: { readonly target: PushTarget; readonly kind: NotifyKind }[] = [];

  send(target: PushTarget, kind: NotifyKind): Promise<PushResult> {
    this.sent.push({ target, kind });
    return Promise.resolve("sent");
  }

  close(): void {}
}

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c", "dev-d"], ...options });
  backends.push(backend);
  return backend;
}

async function records(backend: TestBackend) {
  const { rows } = await backend.pool.query("SELECT report, account, action, reason, reviewer, note, at FROM api.review_records ORDER BY at, ctid");
  return rows.map((row) => ({ ...row, account: encodeBase64url(row.account) }));
}

async function reportOf(backend: TestBackend, by: Person, about: Person | string, extra: Record<string, unknown> = {}): Promise<string> {
  const answer = await report(backend, by, personReport(about, extra));
  expect(answer.status).toBe(200);
  return String(answer.json?.id);
}

describe("the review page as a caller (rule 180)", () => {
  it("is refused every review route where the deployment holds no review key", async () => {
    const backend = await started({ reviewKeys: false });
    for (const [method, target] of [
      ["GET", "/v1/ops/reports"],
      ["POST", `/v1/ops/reports/${"A".repeat(22)}/review`],
      ["POST", `/v1/ops/restrictions/${"A".repeat(43)}/lift`],
    ] as const) {
      const answer = await review(backend, method, target, method === "POST" ? {} : undefined);
      expect([answer.status, answer.json], target).toEqual([403, { error: "caller_not_allowed" }]);
    }
  });

  it("takes only its own key, naming the zero account, on its own routes, and nothing else", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    expect((await review(backend, "GET", "/v1/ops/reports")).json).toEqual({ reports: [] });
    const edge = await review(backend, "GET", "/v1/ops/reports", undefined, { key: "edge-1" });
    expect([edge.status, edge.json]).toEqual([403, { error: "caller_not_allowed" }]);
    expect((await review(backend, "GET", "/v1/ops/reports", undefined, { key: "keyrelease-1" })).json).toEqual({ error: "caller_not_allowed" });
    const named = await review(backend, "GET", "/v1/ops/reports", undefined, { account: ana.account });
    expect([named.status, named.json]).toEqual([403, { error: "caller_not_allowed" }]);
    const unknown = await review(backend, "GET", "/v1/ops/reports", undefined, { key: "review-2" });
    expect([unknown.status, unknown.json]).toEqual([401, { error: "unknown_service_key" }]);
    const app = await backend.send({ method: "GET", target: "/v1/ops/reports", headers: [bearer(ana.token)] });
    expect([app.status, app.json]).toEqual([403, { error: "caller_not_allowed" }]);
    // Its key makes no other request: not for the zero account, and not for a person's.
    for (const account of [NO_ACCOUNT, ana.account]) {
      const other = await backend.send(serviceRequest(backend, { method: "GET", target: "/v1/bundle", account, key: "review" }));
      expect([other.status, other.json]).toEqual([403, { error: "caller_not_allowed" }]);
    }
    const intent = await review(backend, "GET", "/v1/ops/reports", undefined, { intent: new Uint8Array(32) });
    expect(intent.json).toEqual({ error: "invalid_request" });
    const replayed = new Uint8Array(16).fill(4);
    expect((await review(backend, "GET", "/v1/ops/reports", undefined, { nonce: replayed })).status).toBe(200);
    expect((await review(backend, "GET", "/v1/ops/reports", undefined, { nonce: replayed })).json).toEqual({ error: "replayed_request" });
    expect((await review(backend, "GET", "/v1/ops/reports", undefined, { time: START - 61_000 })).json).toEqual({ error: "stale_request" });
  });

  it("is named in its request lines by its key alone", async () => {
    const backend = await started();
    await review(backend, "GET", "/v1/ops/reports");
    expect(backend.logged.filter((line) => line.event === "request").at(-1)?.fields).toMatchObject({ route: "list_reports", caller: "review", user: "review" });
  });
});

describe("list_reports (rule 181)", () => {
  it("answers the open reports oldest first, each with its entries, both accounts, the reported account's standing and the others naming it", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    const first = await reportOf(backend, ana, ben, { note: "first" });
    backend.clock.now += 1000;
    const second = await reportOf(backend, cy, ben, { target: "request", reason: "spam" });
    backend.clock.now += 1000;
    const third = await reportOf(backend, ana, cy);
    backend.clock.now += 1000;
    expect(await reportOf(backend, ana, ben, { reason: "hate" })).toBe(first);
    const answer = await review(backend, "GET", "/v1/ops/reports");
    expect(answer.json).toEqual({
      reports: [
        {
          id: first,
          account: ben.id,
          reporter: ana.id,
          entries: [
            { target: "person", reason: "harassment", note: "first", at: START },
            { target: "person", reason: "hate", at: START + 3000 },
          ],
          standing: { restricted: false, warnings: 0 },
          others: 1,
        },
        {
          id: second,
          account: ben.id,
          reporter: cy.id,
          entries: [{ target: "request", reason: "spam", at: START + 1000 }],
          standing: { restricted: false, warnings: 0 },
          others: 1,
        },
        {
          id: third,
          account: cy.id,
          reporter: ana.id,
          entries: [{ target: "person", reason: "harassment", at: START + 2000 }],
          standing: { restricted: false, warnings: 0 },
          others: 0,
        },
      ],
    });
    const page = await review(backend, "GET", "/v1/ops/reports?limit=1");
    expect(reportsOf(page).map((each) => each.id)).toEqual([first]);
    expect(page.json?.next).toBe(first);
    const rest = await review(backend, "GET", `/v1/ops/reports?after=${first}&limit=5`);
    expect(reportsOf(rest).map((each) => each.id)).toEqual([second, third]);
    expect(rest.json?.next).toBeUndefined();
    expect((await review(backend, "GET", `${QUEUE}?limit=101`)).json).toEqual({ error: "invalid_request" });
    // It reads nothing of anyone's: no Unlock Log entry is appended.
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.unlock_log")).rows[0].n).toBe(0);
  });
});

describe("post_review (rule 182)", () => {
  it("dismisses: the report closes, nothing happens to the account, and the action is recorded with the reviewer", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const id = await reportOf(backend, ana, ben);
    backend.clock.now += 5000;
    const answer = await act(backend, id, "dismiss", "spam", { note: "Not harassment." });
    expect([answer.status, answer.json]).toEqual([200, { id, action: "dismiss", at: START + 5000 }]);
    expect((await review(backend, "GET", "/v1/ops/reports")).json).toEqual({ reports: [] });
    expect(await records(backend)).toEqual([
      { report: id, account: ben.id, action: "dismiss", reason: "spam", reviewer: REVIEWER, note: "Not harassment.", at: START + 5000 },
    ]);
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({ restricted: false });
    const again = await act(backend, id, "warn");
    expect([again.status, again.json]).toEqual([409, { error: "report_closed" }]);
    const missing = await act(backend, encodeBase64url(new Uint8Array(16).fill(1)), "dismiss");
    expect([missing.status, missing.json]).toEqual([404, { error: "report_not_found" }]);
  });

  it("warns: the account gets a warning and its devices the fixed review note, once committed", async () => {
    const apns = new KeptSender();
    const backend = await started({ push: { apns } as PushSenders });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    for (const [target, body] of [
      [`/v1/devices/${ben.device}`, { platform: "ios" }],
      [`/v1/devices/${ben.device}/push`, { service: "apns", token: "b2".repeat(32), environment: "production" }],
    ] as const) {
      const request = { method: "PUT", target, headers: [["content-type", "application/json"]] as [string, string][], body: JSON.stringify(body) };
      expect((await backend.send(appWrite(backend, ben.token, ben.device, request))).status).toBe(200);
    }
    const id = await reportOf(backend, ana, ben);
    backend.clock.now += 1000;
    expect((await act(backend, id, "warn", "harassment")).json).toEqual({ id, action: "warn", at: START + 1000 });
    expect(apns.sent).toEqual([{ target: { token: "b2".repeat(32), environment: "production", sealed: false }, kind: "review" }]);
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({ restricted: false, warning: { reason: "harassment", at: START + 1000 } });
    const action = backend.logged.find((line) => line.event === "review.action");
    expect(action?.fields).toEqual({ action: "warn", reason: "harassment" });
  });

  it("answers a warning that is stored even when its notification can't go, so a retry isn't told the report is closed", async () => {
    const apns: PushSender = {
      send() {
        throw new Error("sender down");
      },
      close() {},
    };
    const backend = await started({ push: { apns } as PushSenders });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    for (const [target, body] of [
      [`/v1/devices/${ben.device}`, { platform: "ios" }],
      [`/v1/devices/${ben.device}/push`, { service: "apns", token: "b3".repeat(32), environment: "production" }],
    ] as const) {
      const request = { method: "PUT", target, headers: [["content-type", "application/json"]] as [string, string][], body: JSON.stringify(body) };
      expect((await backend.send(appWrite(backend, ben.token, ben.device, request))).status).toBe(200);
    }
    const id = await reportOf(backend, ana, ben);
    expect((await act(backend, id, "warn", "harassment")).json).toEqual({ id, action: "warn", at: START });
    expect((await records(backend)).map((record) => record.action)).toEqual(["warn"]);
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({ restricted: false, warning: { reason: "harassment", at: START } });
  });

  it("restricts: the account is restricted with the reason, once, and its standing says so", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    const first = await reportOf(backend, ana, ben);
    const second = await reportOf(backend, cy, ben);
    expect((await act(backend, first, "restrict", "spam")).status).toBe(200);
    backend.clock.now += 1000;
    expect((await act(backend, second, "restrict", "hate")).status).toBe(200);
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({ restricted: true, reason: "spam" });
    expect((await records(backend)).map((record) => record.action)).toEqual(["restrict", "restrict"]);
  });

  it("escalates: the report stays open, marked with the reviewer and the time, and can be escalated again", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const id = await reportOf(backend, ana, ben);
    backend.clock.now += 1000;
    expect((await act(backend, id, "escalate")).status).toBe(200);
    backend.clock.now += 1000;
    expect((await act(backend, id, "escalate", "violence", { reviewer: "lead@example.com" })).status).toBe(200);
    const queue = await review(backend, "GET", "/v1/ops/reports");
    expect(reportsOf(queue)[0]?.escalated).toEqual({ reviewer: "lead@example.com", at: START + 2000 });
    expect((await act(backend, id, "dismiss")).status).toBe(200);
    expect((await records(backend)).map((record) => [record.action, record.reviewer])).toEqual([
      ["escalate", REVIEWER],
      ["escalate", "lead@example.com"],
      ["dismiss", REVIEWER],
    ]);
  });

  it("records a warning or restriction of an account the backend doesn't hold, and does nothing else", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const unheld = encodeBase64url(new Uint8Array(32).fill(5));
    const id = await reportOf(backend, ana, unheld);
    expect((await act(backend, id, "warn")).status).toBe(200);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.warnings")).rows[0].n).toBe(0);
    expect((await records(backend)).map((record) => [record.action, record.account])).toEqual([["warn", unheld]]);
  });

  it("refuses an action, a reason or a reviewer it doesn't list, a note past its size, and a member it doesn't take", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const id = await reportOf(backend, ana, ben);
    for (const body of [
      { action: "ban", reason: "spam", reviewer: REVIEWER },
      { action: "warn", reason: "offensive", reviewer: REVIEWER },
      { action: "warn", reason: "spam", reviewer: "ab" },
      { action: "warn", reason: "spam", reviewer: "a".repeat(321) },
      { action: "warn", reason: "spam", reviewer: "rev\niewer@example.com" },
      { action: "warn", reason: "spam", reviewer: REVIEWER, note: "x".repeat(1001) },
      { action: "warn", reason: "spam", reviewer: REVIEWER, note: "" },
      { action: "warn", reason: "spam" },
      { action: "warn", reason: "spam", reviewer: REVIEWER, account: ben.id },
    ]) {
      const answer = await review(backend, "POST", `/v1/ops/reports/${id}/review`, body);
      expect([answer.status, answer.json], JSON.stringify(body).slice(0, 60)).toEqual([400, { error: "invalid_request" }]);
    }
    expect((await review(backend, "POST", `/v1/ops/reports/${id}/review`, { action: "dismiss", reason: "spam", reviewer: "a".repeat(320) })).status).toBe(200);
    expect(await records(backend)).toHaveLength(1);
  });
});

describe("post_lift (rule 183)", () => {
  it("lifts a restriction and records it with the reviewer's words; an account not restricted is answered the same and records nothing", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    expect((await act(backend, await reportOf(backend, ana, ben), "restrict", "spam")).status).toBe(200);
    backend.clock.now += 1000;
    const lift = (account: string) => review(backend, "POST", `/v1/ops/restrictions/${account}/lift`, { reviewer: REVIEWER, note: "Appeal upheld." });
    expect((await lift(ben.id)).json).toEqual({ account: ben.id, at: START + 1000 });
    expect((await read(backend, ben, "/v1/standing")).json).toEqual({ restricted: false });
    expect((await lift(ben.id)).json).toEqual({ account: ben.id, at: START + 1000 });
    const unheld = encodeBase64url(new Uint8Array(32).fill(8));
    expect((await lift(unheld)).json).toEqual({ account: unheld, at: START + 1000 });
    expect((await records(backend)).map((record) => [record.action, record.report, record.reason, record.note])).toEqual([
      ["restrict", expect.any(String), "spam", null],
      ["lift", null, null, "Appeal upheld."],
    ]);
    expect((await review(backend, "POST", `/v1/ops/restrictions/${ben.id}/lift`, { reviewer: REVIEWER })).json).toEqual({ error: "invalid_request" });
  });
});

describe("resolution records and the purge (rules 115, 121 and 123)", () => {
  it("the purge removes the account's blocks, reports, terms and standing, and the records naming it outlast it for their year", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    const proven = (who: Person, method: string, target: string, body?: unknown) =>
      backend.send(
        appWrite(backend, who.token, who.device, {
          method,
          target,
          headers: [["content-type", "application/json"]],
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
    expect((await proven(ana, "PUT", `/v1/blocks/${ben.id}`)).status).toBe(200);
    expect((await proven(ana, "PUT", "/v1/terms", { version: "2026-10-01" })).status).toBe(200);
    await reportOf(backend, ana, ben);
    expect((await act(backend, await reportOf(backend, ben, ana), "warn")).status).toBe(200);
    expect((await act(backend, await reportOf(backend, cy, ana), "restrict")).status).toBe(200);
    for (const table of ["blocks", "terms", "person_reports", "person_report_entries", "warnings", "restrictions"]) {
      expect(await rowsOf(backend, table, ana.user), table).toBe(1);
    }
    await backend.pool.query(
      "INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, '\\x01', '\\x00000000000000000000000000000001', $2, $2)",
      [ana.user, backend.clock.now],
    );
    expect((await backend.purge()).purged).toBe(1);
    for (const table of ["blocks", "terms", "person_reports", "person_report_entries", "warnings", "restrictions"]) {
      expect(await rowsOf(backend, table, ana.user), table).toBe(0);
    }
    // Ben's report about Ana is his, closed, and kept its 90 days.
    expect(await rowsOf(backend, "person_reports", ben.user)).toBe(1);
    const kept = await records(backend);
    expect(kept.map((record) => [record.action, record.account])).toEqual([
      ["warn", ana.id],
      ["restrict", ana.id],
    ]);
    const now = backend.clock.now;
    await sweepPeople(backend.pool, now + 364 * DAY_MS);
    expect(await records(backend)).toHaveLength(2);
    await sweepPeople(backend.pool, now + REVIEW_RECORD_KEEP_MS + 1);
    expect(await records(backend)).toEqual([]);
  });

  it("warnings are kept, and counted in standing, for 90 days", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    expect((await act(backend, await reportOf(backend, ana, ben), "warn")).status).toBe(200);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.warnings")).rows[0].n).toBe(1);
    await sweepPeople(backend.pool, START + 90 * DAY_MS - 1);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.warnings")).rows[0].n).toBe(1);
    await sweepPeople(backend.pool, START + 90 * DAY_MS);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.warnings")).rows[0].n).toBe(0);
  });
});
