// Rules 154 to 156 against the real backend, with the fake core's heads and proofs and push senders that keep what they're given.
import { JOIN_NOTICE_LIMITS, JOIN_NOTICE_MS } from "@sylo/protocol/api/routes";
import { afterEach, describe, expect, it } from "vitest";
import { secretHash } from "../auth/users.ts";
import { fcmMessage, type NotifyKind, type PushResult, type PushSender, type PushSenders, type PushTarget, type SealedNotice } from "../push/notifications.ts";
import { bearer, devSignIn, json, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { appWrite, deviceId, enroll } from "../test/fake-requests.ts";
import { joinNoticeWait, sweepJoinNotices } from "./join-notice.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const PHONE = deviceId(1);
const LAPTOP = deviceId(2);
const APNS_TOKEN = "a1".repeat(32);
const FCM_TOKEN = "c9Xq-2:APA91bH_fcm-token";
const MINUTE = 60_000;

class KeptSender implements PushSender {
  readonly sent: { readonly target: PushTarget; readonly kind: NotifyKind; readonly notice: SealedNotice | undefined }[] = [];

  send(target: PushTarget, kind: NotifyKind, notice?: SealedNotice): Promise<PushResult> {
    this.sent.push({ target, kind, notice });
    return Promise.resolve("sent");
  }

  close(): void {}
}

async function started(push: PushSenders = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"], push });
  backends.push(backend);
  return backend;
}

/** An account on PHONE and LAPTOP, each registered with the sign-in's session and holding a push token. */
async function account(backend: TestBackend, name = "dev-a"): Promise<SignedIn> {
  const user = await devSignIn(backend, name);
  await enroll(backend, user, [PHONE, LAPTOP], name);
  for (const [device, platform, token] of [
    [PHONE, "ios", { service: "apns", token: APNS_TOKEN, environment: "production" }],
    [LAPTOP, "android", { service: "fcm", token: FCM_TOKEN }],
  ] as const) {
    expect((await backend.send(appWrite(backend, user.token, device, json("PUT", `/v1/devices/${device}`, { platform })))).status).toBe(200);
    expect((await backend.send(appWrite(backend, user.token, device, json("PUT", `/v1/devices/${device}/push`, token)))).status).toBe(200);
  }
  return user;
}

/** A backend token for the session, renewed now: the tests move the clock past a token's 15 minutes. */
async function tokenOf(backend: TestBackend, who: SignedIn | string): Promise<string> {
  if (typeof who === "string") {
    return who;
  }
  const renewed = await backend.send(json("POST", "/auth/token", { session: who.session }));
  return String(renewed.json?.backendToken);
}

const ask = async (backend: TestBackend, who: SignedIn | string) =>
  backend.send({ method: "POST", target: "/v1/join-notice", headers: [bearer(await tokenOf(backend, who))], body: "" });
const read = async (backend: TestBackend, who: SignedIn | string) =>
  backend.send({ method: "GET", target: "/v1/join-notice", headers: [bearer(await tokenOf(backend, who))] });

describe("post_join_notice", () => {
  it("sends every listed device's token the fixed join alert, from a new device signed in to the account", async () => {
    const apns = new KeptSender();
    const fcm = new KeptSender();
    const backend = await started({ apns, fcm });
    await account(backend);
    const newDevice = await devSignIn(backend, "dev-a");
    const answer = await ask(backend, newDevice);
    expect([answer.status, answer.json]).toEqual([200, { tokens: 2, sent: 2 }]);
    expect(apns.sent).toEqual([{ target: { token: APNS_TOKEN, environment: "production", sealed: false }, kind: "join", notice: undefined }]);
    expect(fcm.sent).toEqual([{ target: { token: FCM_TOKEN, environment: undefined, sealed: false }, kind: "join", notice: undefined }]);
  });

  it("is refused without a session, with a session that isn't valid, and with a companion session", async () => {
    const backend = await started();
    const ana = await account(backend);
    const none = await backend.send({ method: "POST", target: "/v1/join-notice", headers: [], body: "" });
    expect([none.status, none.json]).toEqual([401, { error: "unauthenticated" }]);
    const forged = await ask(backend, `${ana.token.slice(0, -4)}AAAA`);
    expect(forged.json).toEqual({ error: "unauthenticated" });
    const companion = await devSignIn(backend, "dev-a");
    await backend.pool.query("UPDATE api.sessions SET grant_id = $2 WHERE secret_hash = $1", [
      secretHash(Buffer.from(companion.session, "base64url")),
      Buffer.alloc(32, 9),
    ]);
    expect((await ask(backend, companion)).json).toEqual({ error: "caller_not_allowed" });
  });

  it("is refused for a user with no account yet: there is nobody to ask", async () => {
    const backend = await started();
    const fresh = await devSignIn(backend, "dev-b");
    expect((await ask(backend, fresh)).json).toEqual({ error: "no_bundle" });
  });

  it("is refused from a device the newest head lists, by its registration's session or a pairing's, and sends nothing", async () => {
    const apns = new KeptSender();
    const backend = await started({ apns });
    const ana = await account(backend);
    const listed = await ask(backend, ana);
    expect([listed.status, listed.json]).toEqual([403, { error: "wrong_device" }]);
    // A pairing's session names its device before it registers; once the head lists that device, it asks no one either.
    const paired = await devSignIn(backend, "dev-a");
    await backend.pool.query("UPDATE api.sessions SET device = $2 WHERE secret_hash = $1", [
      secretHash(Buffer.from(paired.session, "base64url")),
      Buffer.from(LAPTOP, "base64url"),
    ]);
    expect((await ask(backend, paired)).json).toEqual({ error: "wrong_device" });
    expect(apns.sent).toEqual([]);
    const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.join_notices");
    expect(rows[0]?.n).toBe(0);
  });

  it("is refused past 2 asks in ten minutes from one device, with the wait, and records nothing for a refusal", async () => {
    const apns = new KeptSender();
    const backend = await started({ apns });
    await account(backend);
    const newDevice = await devSignIn(backend, "dev-a");
    expect((await ask(backend, newDevice)).status).toBe(200);
    backend.clock.now += MINUTE;
    expect((await ask(backend, newDevice)).status).toBe(200);
    backend.clock.now += MINUTE;
    const third = await ask(backend, newDevice);
    expect([third.status, third.json, third.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, String(8 * 60)]);
    expect(apns.sent).toHaveLength(2);
    backend.clock.now += 8 * MINUTE;
    expect((await ask(backend, newDevice)).status).toBe(200);
    const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.join_notices");
    expect(rows[0]?.n).toBe(3);
  });

  it("is refused past 3 asks in ten minutes from the account's sessions together", async () => {
    const backend = await started();
    await account(backend);
    const sessions = await Promise.all([1, 2, 3, 4].map(() => devSignIn(backend, "dev-a")));
    for (const [index, session] of sessions.entries()) {
      const answer = await ask(backend, session);
      expect(answer.status).toBe(index < 3 ? 200 : 429);
    }
  });

  it("is refused past 5 asks in a day from one device, and 10 from the account, however spread out", async () => {
    const backend = await started();
    await account(backend);
    const first = await devSignIn(backend, "dev-a");
    for (let index = 0; index < 5; index += 1) {
      expect((await ask(backend, first)).status).toBe(200);
      backend.clock.now += 11 * MINUTE;
    }
    expect((await ask(backend, first)).json).toEqual({ error: "rate_limited" });
    const others = await Promise.all([1, 2, 3].map(() => devSignIn(backend, "dev-a")));
    let taken = 5;
    for (const session of others) {
      for (let index = 0; index < 2; index += 1) {
        const answer = await ask(backend, session);
        expect(answer.status).toBe(taken < 10 ? 200 : 429);
        taken += answer.status === 200 ? 1 : 0;
        backend.clock.now += 11 * MINUTE;
      }
    }
    expect(taken).toBe(10);
    // A day after the first ask, the first device may ask again.
    backend.clock.now += 24 * 60 * MINUTE;
    expect((await ask(backend, first)).status).toBe(200);
  });

  it("takes no body: one is refused", async () => {
    const backend = await started();
    await account(backend);
    const newDevice = await devSignIn(backend, "dev-a");
    const withBody = await backend.send(json("POST", "/v1/join-notice", { pairing: "x" }, [bearer(newDevice.token)]));
    expect(withBody.json).toEqual({ error: "too_large" });
  });

  it("logs the route, the status and the counts, and never the user, a session, a device or a token", async () => {
    const apns = new KeptSender();
    const backend = await started({ apns });
    const ana = await account(backend);
    const newDevice = await devSignIn(backend, "dev-a");
    backend.logged.splice(0);
    await ask(backend, newDevice);
    await ask(backend, ana);
    await read(backend, ana);
    const requests = backend.logged.filter((entry) => entry.event === "request");
    expect(requests.map((entry) => [entry.fields.route, entry.fields.status, entry.fields.user])).toEqual([
      ["post_join_notice", 200, undefined],
      ["post_join_notice", 403, undefined],
      ["get_join_notice", 200, undefined],
    ]);
    const text = JSON.stringify(backend.logged);
    for (const secret of [ana.user, newDevice.session, PHONE, LAPTOP, APNS_TOKEN, FCM_TOKEN]) {
      expect(text).not.toContain(secret);
    }
    expect(backend.logged.find((entry) => entry.event === "notify")?.fields).toMatchObject({ kind: "join", tokens: 2, sent: 1 });
  });
});

describe("get_join_notice", () => {
  it("answers the newest ask's time while it is under 5 minutes old, then nothing", async () => {
    const backend = await started();
    const ana = await account(backend);
    expect((await read(backend, ana)).json).toEqual({});
    const newDevice = await devSignIn(backend, "dev-a");
    await ask(backend, newDevice);
    const at = backend.clock.now;
    backend.clock.now += JOIN_NOTICE_MS - 1;
    expect((await read(backend, ana)).json).toEqual({ at });
    backend.clock.now += 1;
    expect((await read(backend, ana)).json).toEqual({});
  });

  it("leaves out an ask the reading session made itself, whichever session reads", async () => {
    const backend = await started();
    const ana = await account(backend);
    const newDevice = await devSignIn(backend, "dev-a");
    await ask(backend, newDevice);
    expect(((await read(backend, ana)).json as { at?: number }).at).toBe(backend.clock.now);
    expect((await read(backend, newDevice)).json).toEqual({});
  });

  it("is only the account's own: another person's asks aren't read", async () => {
    const backend = await started();
    await account(backend, "dev-a");
    const bob = await devSignIn(backend, "dev-b");
    await enroll(backend, bob, [deviceId(7)], "dev-b");
    await ask(backend, await devSignIn(backend, "dev-a"));
    expect((await read(backend, bob)).json).toEqual({});
  });
});

describe("the sweep and the purge", () => {
  it("deletes the asks a day old and keeps the newer ones", async () => {
    const backend = await started();
    await account(backend);
    await ask(backend, await devSignIn(backend, "dev-a"));
    backend.clock.now += 12 * 60 * MINUTE;
    await ask(backend, await devSignIn(backend, "dev-a"));
    expect(await sweepJoinNotices(backend.pool, backend.clock.now + 12 * 60 * MINUTE)).toBe(1);
    const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.join_notices");
    expect(rows[0]?.n).toBe(1);
  });
});

describe("the notification itself", () => {
  it("is kept 5 minutes on FCM, collapses with the devices' notices, and holds no notice", () => {
    const message = JSON.parse(fcmMessage(FCM_TOKEN, "join"));
    expect(message).toEqual({
      message: {
        token: FCM_TOKEN,
        notification: { body: "A device wants to join your Sylo" },
        data: { kind: "join" },
        android: { priority: "HIGH", collapse_key: "sylo-devices", ttl: "300s", notification: { tag: "sylo-devices", body_loc_key: "sylo_alert_join" } },
      },
    });
    // Every other kind keeps FCM's own default.
    expect(JSON.parse(fcmMessage(FCM_TOKEN, "device")).message.android.ttl).toBeUndefined();
  });
});

describe("joinNoticeWait", () => {
  const now = 10 * 86_400_000;
  it("lets an ask through under every limit, and waits for the oldest counted ask to leave its window past one", () => {
    expect(joinNoticeWait({ account: [], device: [] }, now)).toBeUndefined();
    expect(joinNoticeWait({ account: [now - MINUTE], device: [now - MINUTE] }, now)).toBeUndefined();
    expect(joinNoticeWait({ account: [now - MINUTE, now - 3 * MINUTE], device: [now - MINUTE, now - 3 * MINUTE] }, now)).toBe(7 * 60);
    const day = Array.from({ length: JOIN_NOTICE_LIMITS.account.day }, (_, index) => now - (index + 1) * 2 * 60 * MINUTE);
    expect(joinNoticeWait({ account: day, device: [] }, now)).toBe((24 * 60 - 20 * 60) * 60);
  });
});
