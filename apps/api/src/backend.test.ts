// The sweeps the backend runs on its own timer: nonces, sign-in codes and pairings each minute, ended intents, sessions, deposits, reports,
// pairing ids and logins on the first minute and each hour after it, with a content-free line counting what went.
import { afterEach, expect, it, vi } from "vitest";
import { APPLE_NOTIFICATION_KEEP_MS } from "./apple-notifications.ts";
import { SESSION_KEEP_MS } from "./auth/sessions.ts";
import { ENDED_SWEEP_EVERY, SWEEP_MS, startSweeps } from "./backend.ts";
import type { LogEvent, LogFields } from "./log.ts";
import { devSignIn, json, START, startBackend, type TestBackend } from "./test/backend.ts";
import { INTENT_KEEP_MS } from "./v1/intents.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

// Waits in real time for the sweep a timer tick started, which runs its queries after the tick returns.
async function until(done: () => boolean): Promise<void> {
  for (let waited = 0; !done(); waited += 10) {
    if (waited > 10_000) {
      throw new Error("the sweep never finished");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it("forgets ended intents, sessions and deposits on the first minute's sweep and each hour's after it, and logs only counts", async () => {
  const backend = await startBackend();
  backends.push(backend);
  const signedIn = await devSignIn(backend);
  const signedOut = await devSignIn(backend);
  expect((await backend.send(json("POST", "/auth/sign-out", { session: signedOut.session }))).status).toBe(200);
  // An intent as registration keeps it, ended at `exp`.
  const ended = (exp: number, fill: number) =>
    backend.pool.query(
      "INSERT INTO api.intents (user_id, id, kind, root, intent, scopes, nbf, exp, reads, registered) VALUES ($1, $2, 'session', $2, '\\x01', '[]', $3, $4, 1, $3)",
      [signedIn.user, new Uint8Array(32).fill(fill), exp - 1, exp],
    );
  await ended(START, 1);
  // A deposit as put_deposit keeps it, for an intent that ended at START.
  await backend.pool.query("INSERT INTO api.deposits (user_id, intent, root, deposit, exp, at) VALUES ($1, $2, $2, '\\x01', $3, $4)", [
    signedIn.user,
    new Uint8Array(32).fill(9),
    START,
    START - 1,
  ]);
  backend.clock.now = START + Math.max(INTENT_KEEP_MS, SESSION_KEEP_MS) + 1;
  // An Apple notification's id as its route keeps it, taken just over 30 days ago.
  await backend.pool.query("INSERT INTO api.apple_notifications (id, type, received_at) VALUES ($1, 'DID_RENEW', $2)", [
    "6f1d2c3b-4a59-4e8d-9c7b-0a1b2c3d4e5f",
    backend.clock.now - APPLE_NOTIFICATION_KEEP_MS - 1,
  ]);
  // Billing counts as the commercial edition's routes take them: one of the hour before the previous, which goes, and one of the previous, which stays.
  const hour = Math.floor(backend.clock.now / 3_600_000);
  for (const counted of [hour - 2, hour - 1]) {
    await backend.pool.query("INSERT INTO api.billing_counts (kind, user_id, hour, n) VALUES ('pages', $1, $2, 1)", [signedIn.user, counted]);
  }
  const logged: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
  // Each sweep's first statement goes out within the tick, so which tables a tick sweeps shows at once.
  const query = vi.spyOn(backend.served, "query");
  const swept = (): string[] =>
    query.mock.calls
      .map(([text]) => String(text))
      .filter((text) => text.startsWith("DELETE FROM api."))
      .map((text) => text.split(" ", 3)[2] ?? "");

  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = startSweeps(backend.served, () => backend.clock.now, { event: (event, fields = {}) => logged.push({ event, fields }) });
  vi.advanceTimersByTime(SWEEP_MS);
  expect(swept()).toEqual([
    "api.nonces",
    "api.email_codes",
    "api.pairings",
    "api.intents",
    "api.sessions",
    "api.deposits",
    "api.feedback",
    "api.person_reports",
    "api.warnings",
    "api.review_records",
    "api.invites",
    "api.peer_cards",
    "api.peer_lines",
    "api.talk_cards",
    "api.pairing_ids",
    "api.logins",
    "api.join_notices",
    "api.stripe_events",
    "api.apple_notifications",
    "api.billing_counts",
    "api.slack_install_states",
    "api.slack_link_states",
  ]);
  await until(() => logged.length > 0);
  expect(logged).toEqual([
    {
      event: "sweep.ended",
      fields: {
        intents: 1,
        sessions: 1,
        deposits: 1,
        feedback: 0,
        people: 0,
        pairingIds: 0,
        logins: 0,
        joinNotices: 0,
        stripeEvents: 0,
        appleNotifications: 1,
        billingCounts: 1,
        slackStates: 0,
        ms: expect.any(Number),
      },
    },
  ]);

  // The minutes before the hour sweep nonces, codes and pairings alone, leaving the next ended intent to the hour's sweep.
  await ended(START, 2);
  query.mockClear();
  vi.advanceTimersByTime(SWEEP_MS * (ENDED_SWEEP_EVERY - 1));
  expect(swept()).toHaveLength(3 * (ENDED_SWEEP_EVERY - 1));
  expect(new Set(swept())).toEqual(new Set(["api.nonces", "api.email_codes", "api.pairings"]));
  vi.advanceTimersByTime(SWEEP_MS);
  expect(swept().slice(-19)).toEqual([
    "api.intents",
    "api.sessions",
    "api.deposits",
    "api.feedback",
    "api.person_reports",
    "api.warnings",
    "api.review_records",
    "api.invites",
    "api.peer_cards",
    "api.peer_lines",
    "api.talk_cards",
    "api.pairing_ids",
    "api.logins",
    "api.join_notices",
    "api.stripe_events",
    "api.apple_notifications",
    "api.billing_counts",
    "api.slack_install_states",
    "api.slack_link_states",
  ]);
  await until(() => logged.length > 1);
  stop();
  expect(logged.slice(1)).toEqual([
    {
      event: "sweep.ended",
      fields: {
        intents: 1,
        sessions: 0,
        deposits: 0,
        feedback: 0,
        people: 0,
        pairingIds: 0,
        logins: 0,
        joinNotices: 0,
        stripeEvents: 0,
        appleNotifications: 0,
        billingCounts: 0,
        slackStates: 0,
        ms: expect.any(Number),
      },
    },
  ]);
  const { rows } = await backend.pool.query("SELECT (SELECT count(*)::int FROM api.intents) AS intents, (SELECT count(*)::int FROM api.sessions) AS sessions");
  expect(rows[0]).toEqual({ intents: 0, sessions: 1 });
  expect((await backend.pool.query("SELECT hour FROM api.billing_counts")).rows).toEqual([{ hour: hour - 1 }]);
});
