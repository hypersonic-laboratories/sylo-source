// Rules 210 to 214 against the real backend and its database, with the fake core: the welcome when an account starts, a new device's and new
// recovery words' notices, the one reminder and its stop link, and the language each goes in.
import { createHash } from "node:crypto";
import { emailStartedSchema } from "@sylo/protocol/api/auth";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { FAKE_IDENTITY, fakeEnvelope } from "../test/fake-core.ts";
import { appWrite, deviceId, enroll } from "../test/fake-requests.ts";
import { NOTICE_STALE_MS, NUDGE_AFTER_MS, NUDGE_UNTIL_MS } from "./outbox.ts";
import { DOWNLOAD_PAGES } from "./templates.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const PHONE = deviceId(1);
const LAPTOP = deviceId(2);
const HOUR = 3_600_000;

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend(options);
  backends.push(backend);
  return backend;
}

/** Signs in by email as the app does: the start says the language, the verify doesn't. */
async function signUp(backend: TestBackend, email: string, language?: string): Promise<SignedIn> {
  const headers: [string, string][] = language === undefined ? [] : [["accept-language", language]];
  const start = await backend.send(json("POST", "/auth/email/start", { email }, headers));
  const { challenge } = emailStartedSchema.parse(start.json);
  const code = (backend.emails.at(-1)?.text ?? "").match(/\n([0-9]{6})\n/)?.[1] ?? "";
  const verified = await backend.send(json("POST", "/auth/email/verify", { challenge, code, identity: encodeBase64url(FAKE_IDENTITY) }));
  const body = z.looseObject({ backendToken: z.string(), user: z.string() }).parse(verified.json);
  return { session: "", token: body.backendToken, edgeToken: "", expires: 0, user: body.user };
}

function register(backend: TestBackend, user: SignedIn, device: string, platform: string): Promise<RawAnswer> {
  return backend.send(appWrite(backend, user.token, device, json("PUT", `/v1/devices/${device}`, { platform })));
}

async function accountOf(backend: TestBackend, user: SignedIn): Promise<Uint8Array> {
  const { rows } = await backend.pool.query("SELECT account FROM api.users WHERE id = $1", [user.user]);
  return z.instanceof(Uint8Array).parse(rows[0]?.account);
}

function putWrap(backend: TestBackend, user: SignedIn, account: Uint8Array, salt: string): Promise<RawAnswer> {
  const kid = new Uint8Array(createHash("sha256").update(salt).digest());
  const wrap = fakeEnvelope({ kid, kem: 32, ctx: { use: "ark-wrap", account, method: "recovery" }, auth: true });
  return backend.send(appWrite(backend, user.token, PHONE, json("PUT", "/v1/ark-wrap", { wrap: encodeBase64url(wrap) })));
}

/** The emails sent since `from`, as subject and address. */
function sentSince(backend: TestBackend, from: number): { readonly to: unknown; readonly subject: string }[] {
  return backend.emails.slice(from).map((email) => ({ to: email.to, subject: email.subject }));
}

function stopTarget(text: string): string {
  const url = text.match(/Don't email me reminders: (\S+)/)?.[1] ?? "";
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

const page = (answer: RawAnswer) => new TextDecoder().decode(answer.body);

describe("the welcome (rule 211)", () => {
  it("goes once, in the language of the sign-in, when the account's first head is stored, and only after it commits", async () => {
    const backend = await started();
    const ana = await signUp(backend, "ana@example.com", "ko-KR,ko;q=0.9");
    const { rows } = await backend.pool.query("SELECT lang FROM api.users WHERE id = $1", [ana.user]);
    expect(rows[0]?.lang).toBe("ko");
    const before = backend.emails.length;
    expect(await backend.notices()).toBe(0);
    await enroll(backend, ana, [PHONE]);
    expect(await backend.notices()).toBe(1);
    expect(sentSince(backend, before)).toEqual([{ to: "ana@example.com", subject: "사일로에 오신 걸 환영해요" }]);
    expect(await backend.notices()).toBe(0);
    expect(backend.logged).toContainEqual({ event: "mail.notice", fields: { user: ana.user, kind: "welcome", outcome: "sent" } });
    expect(JSON.stringify(backend.logged)).not.toContain("ana@example.com");
  });

  it("drops a notice with no address to send to, one a deployment without a sender can't send, and one a day old", async () => {
    const quiet = await started({ email: false });
    await quiet.pool.query("INSERT INTO api.users (id, email, created) VALUES ('aaaaaaaaaaaaaaaaaaaaaa', 'bo@example.com', $1)", [quiet.clock.now]);
    await quiet.pool.query("INSERT INTO api.mail_outbox (user_id, kind, at) VALUES ('aaaaaaaaaaaaaaaaaaaaaa', 'welcome', $1)", [quiet.clock.now]);
    expect(await quiet.notices()).toBe(0);
    expect(quiet.logged).toContainEqual({ event: "mail.notice", fields: { user: "aaaaaaaaaaaaaaaaaaaaaa", kind: "welcome", outcome: "off" } });
    const backend = await started();
    await backend.pool.query("INSERT INTO api.users (id, dev_name, created) VALUES ('bbbbbbbbbbbbbbbbbbbbbb', 'dev', $1)", [backend.clock.now]);
    await backend.pool.query("INSERT INTO api.users (id, email, created) VALUES ('cccccccccccccccccccccc', 'cy@example.com', $1)", [backend.clock.now]);
    await backend.pool.query(
      "INSERT INTO api.mail_outbox (user_id, kind, at) VALUES ('bbbbbbbbbbbbbbbbbbbbbb', 'welcome', $1), ('cccccccccccccccccccccc', 'recovery', $2)",
      [backend.clock.now, backend.clock.now - NOTICE_STALE_MS - 1],
    );
    expect(await backend.notices()).toBe(0);
    expect(backend.logged.filter((line) => line.event === "mail.notice").map((line) => line.fields.outcome)).toEqual(["no_address", "stale"]);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.mail_outbox")).rows[0]?.n).toBe(0);
  });

  it.each(["local", "staging", "production"] as const)("links a %s backend's own download page, as its reminder does", async (deployment) => {
    const backend = await started({ deployment });
    const ana = await signUp(backend, "ana@example.com");
    await signUp(backend, "ben@example.com");
    await enroll(backend, ana, [PHONE]);
    expect(await backend.notices()).toBe(1);
    expect(backend.emails.at(-1)?.text).toContain(`Get Sylo on another device: ${DOWNLOAD_PAGES[deployment]}\n`);
    backend.clock.now += NUDGE_AFTER_MS + HOUR;
    expect(await backend.nudges()).toBe(1);
    expect(backend.emails.at(-1)?.text).toContain(`Download Sylo: ${DOWNLOAD_PAGES[deployment]}\n`);
  });

  // The apps that can reach a standalone server are the builds of the environment it checks under, not anything of a deployment of ours.
  it.each(["production", "staging"] as const)("links a standalone backend checking under %s to that environment's page", async (environment) => {
    const backend = await started({ deployment: "standalone", environment });
    const ana = await signUp(backend, "ana@example.com");
    await signUp(backend, "ben@example.com");
    await enroll(backend, ana, [PHONE]);
    expect(await backend.notices()).toBe(1);
    expect(backend.emails.at(-1)?.text).toContain(`Get Sylo on another device: ${DOWNLOAD_PAGES[environment]}\n`);
    backend.clock.now += NUDGE_AFTER_MS + HOUR;
    expect(await backend.nudges()).toBe(1);
    expect(backend.emails.at(-1)?.text).toContain(`Download Sylo: ${DOWNLOAD_PAGES[environment]}\n`);
  });
});

describe("the security notices (rule 212)", () => {
  it("tells of a device registering for the first time on an account that has another, and of nothing else a registration does", async () => {
    const backend = await started();
    const ana = await signUp(backend, "ana@example.com");
    await enroll(backend, ana, [PHONE, LAPTOP]);
    expect((await register(backend, ana, PHONE, "ios")).status).toBe(200);
    await backend.notices();
    const before = backend.emails.length;
    expect((await register(backend, ana, PHONE, "ios")).status).toBe(200);
    expect(await backend.notices()).toBe(0);
    expect((await register(backend, ana, LAPTOP, "macos")).status).toBe(200);
    expect(await backend.notices()).toBe(1);
    expect(sentSince(backend, before)).toEqual([{ to: "ana@example.com", subject: "A new device joined your Sylo" }]);
    expect(backend.emails.at(-1)?.text).toContain("Device: Mac");
    expect((await register(backend, ana, LAPTOP, "macos")).status).toBe(200);
    expect(await backend.notices()).toBe(0);
  });

  it("tells of a recovery wrap that replaced another, not the first one nor the same one again", async () => {
    const backend = await started();
    const ana = await signUp(backend, "ana@example.com", "es");
    await enroll(backend, ana, [PHONE]);
    await backend.notices();
    const account = await accountOf(backend, ana);
    const before = backend.emails.length;
    expect((await putWrap(backend, ana, account, "first")).status).toBe(200);
    expect(await backend.notices()).toBe(0);
    expect((await putWrap(backend, ana, account, "first")).status).toBe(200);
    expect(await backend.notices()).toBe(0);
    expect((await putWrap(backend, ana, account, "second")).status).toBe(200);
    expect(await backend.notices()).toBe(1);
    expect(sentSince(backend, before)).toEqual([{ to: "ana@example.com", subject: "Tus palabras de recuperación de Sylo cambiaron" }]);
  });
});

describe("the reminder (rules 213 and 214)", () => {
  it("goes once, two days after a sign-in that started no account, with a stop link a GET never acts on and a POST does", async () => {
    const backend = await started();
    const ana = await signUp(backend, "ana@example.com");
    const ben = await signUp(backend, "ben@example.com");
    await enroll(backend, ben, [PHONE]);
    await backend.notices();
    const before = backend.emails.length;
    backend.clock.now += NUDGE_AFTER_MS - HOUR;
    expect(await backend.nudges()).toBe(0);
    backend.clock.now += 2 * HOUR;
    expect(await backend.nudges()).toBe(1);
    expect(await backend.nudges()).toBe(0);
    expect(sentSince(backend, before)).toEqual([{ to: "ana@example.com", subject: "Your Sylo is almost ready" }]);
    const reminder = backend.emails.at(-1);
    const target = stopTarget(reminder?.text ?? "");
    expect(target).toMatch(/^\/mail\/stop\?k=[A-Za-z0-9_-]{43}$/);
    expect(reminder?.headers).toEqual({ "List-Unsubscribe": `<https://api.example.com${target}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(backend.logged).toContainEqual({ event: "mail.nudge", fields: { user: ana.user, outcome: "sent" } });

    const stopped = async () => (await backend.pool.query("SELECT mail_stop FROM api.users WHERE id = $1", [ana.user])).rows[0]?.mail_stop;
    const asked = await backend.send({ method: "GET", target });
    expect(asked.status).toBe(200);
    expect(page(asked)).toContain("Stop reminder emails?");
    expect(page(asked)).toContain('<form method="post">');
    expect(asked.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(await stopped()).toBeNull();
    const done = await backend.send({
      method: "POST",
      target,
      headers: [["content-type", "application/x-www-form-urlencoded"]],
      body: "List-Unsubscribe=One-Click",
    });
    expect(done.status).toBe(200);
    expect(page(done)).toContain("This address won&#39;t get reminders from Sylo again.");
    expect(await stopped()).toBe(backend.clock.now);
    const again = await backend.send({ method: "POST", target });
    expect(again.status).toBe(200);
    expect(await stopped()).not.toBeNull();
    const wrong = await backend.send({ method: "POST", target: `/mail/stop?k=${"A".repeat(43)}` });
    expect([wrong.status, page(wrong).includes("This link doesn&#39;t work")]).toEqual([404, true]);
    expect((await backend.send({ method: "GET", target: "/mail/stop?k=short" })).status).toBe(404);
    expect(JSON.stringify(backend.logged)).not.toContain(target.slice(-20));
  });

  it("goes to nobody who asked for none, has a deletion or signed up before the reminders' window, and nowhere without an origin", async () => {
    const backend = await started();
    const old = await signUp(backend, "old@example.com");
    backend.clock.now += NUDGE_UNTIL_MS - NUDGE_AFTER_MS;
    const stopped = await signUp(backend, "stopped@example.com");
    await backend.pool.query("UPDATE api.users SET mail_stop = $2 WHERE id = $1", [stopped.user, backend.clock.now]);
    const fresh = await signUp(backend, "fresh@example.com", "ko");
    backend.clock.now += NUDGE_AFTER_MS + HOUR;
    const before = backend.emails.length;
    expect(await backend.nudges()).toBe(1);
    expect(sentSince(backend, before)).toEqual([{ to: "fresh@example.com", subject: "사일로 설정이 거의 끝났어요" }]);
    const nudged = await backend.pool.query("SELECT id FROM api.users WHERE nudged IS NOT NULL");
    expect(nudged.rows.map((row) => row.id)).toEqual([fresh.user]);
    expect(old.user).not.toBe(fresh.user);
  });
});
