// Rules 105 to 110 against the real backend, with the fake core's heads and proofs and push senders that keep what they're given.
import { afterEach, describe, expect, it } from "vitest";
import type { ChatAlert, NotifyKind, PushResult, PushSender, PushSenders, PushTarget, SealedNotice } from "../push/notifications.ts";
import { bearer, devSignIn, emailSignIn, json, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { fakeHead } from "../test/fake-core.ts";
import { appWrite, deviceId, enroll, postHead, serviceRequest } from "../test/fake-requests.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const PHONE = deviceId(1);
const LAPTOP = deviceId(2);
const STRANGER = deviceId(3);
const TABLET = deviceId(4);
const APNS_TOKEN = "a1".repeat(32);
const OTHER_APNS_TOKEN = "b2".repeat(32);
const FCM_TOKEN = "c9Xq-2:APA91bH_fcm-token";

/** A push service's sender that keeps each notification and answers with `result` for its token, or `sent`. */
class KeptSender implements PushSender {
  readonly sent: { readonly target: PushTarget; readonly kind: NotifyKind; readonly notice: SealedNotice | ChatAlert | undefined }[] = [];
  readonly results = new Map<string, PushResult>();

  send(target: PushTarget, kind: NotifyKind, notice?: SealedNotice | ChatAlert): Promise<PushResult> {
    this.sent.push({ target, kind, notice });
    return Promise.resolve(this.results.get(target.token) ?? "sent");
  }

  close(): void {}
}

interface Person {
  readonly user: SignedIn;
  readonly account: Uint8Array;
}

async function started(push: PushSenders = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"], push });
  backends.push(backend);
  return backend;
}

async function person(backend: TestBackend, name: string, devices: readonly string[] = [PHONE, LAPTOP]): Promise<Person> {
  const user = await devSignIn(backend, name);
  const account = await enroll(backend, user, devices, name);
  for (const [index, device] of devices.entries()) {
    const registered = await backend.send(
      appWrite(backend, user.token, device, json("PUT", `/v1/devices/${device}`, { platform: index === 0 ? "ios" : "android" })),
    );
    expect(registered.status).toBe(200);
  }
  return { user, account };
}

function setToken(backend: TestBackend, who: Person, device: string, body: unknown, by = device) {
  return backend.send(appWrite(backend, who.user.token, by, json("PUT", `/v1/devices/${device}/push`, body)));
}

function removeToken(backend: TestBackend, who: Person, device: string, by = device) {
  return backend.send(appWrite(backend, who.user.token, by, { method: "DELETE", target: `/v1/devices/${device}/push` }));
}

function notify(backend: TestBackend, who: Person, kind: string, notice?: unknown) {
  return backend.send(serviceRequest(backend, { method: "POST", target: "/v1/notify", account: who.account, body: JSON.stringify({ kind, notice }) }));
}

// An id of 16 bytes and an envelope, as base64url text.
const NOTICE = { id: Buffer.alloc(16, 1).toString("base64url"), envelope: Buffer.alloc(40, 7).toString("base64url") };

const apns = (token = APNS_TOKEN, environment = "production", sealed?: boolean) => ({ service: "apns", token, environment, sealed });
const fcm = (token = FCM_TOKEN, sealed?: boolean) => ({ service: "fcm", token, sealed });

describe("put_push_token", () => {
  it("sets a registered device's token, by its own proof, and answers it without the token", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const answer = await setToken(backend, ana, PHONE, apns());
    expect([answer.status, answer.json]).toEqual([200, { device: PHONE, service: "apns", environment: "production", at: backend.clock.now }]);
    const android = await setToken(backend, ana, LAPTOP, fcm());
    expect(android.json).toEqual({ device: LAPTOP, service: "fcm", at: backend.clock.now });
  });

  it("replaces the token a device holds, and setting the same one again moves only when it was set", async () => {
    const apnsSender = new KeptSender();
    const backend = await started({ apns: apnsSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    backend.clock.now += 1000;
    expect((await setToken(backend, ana, PHONE, apns(OTHER_APNS_TOKEN, "development"))).json).toMatchObject({ environment: "development" });
    expect((await setToken(backend, ana, PHONE, apns(OTHER_APNS_TOKEN, "development"))).json).toMatchObject({ at: backend.clock.now });
    await notify(backend, ana, "message");
    expect(apnsSender.sent).toEqual([{ target: { token: OTHER_APNS_TOKEN, environment: "development", sealed: false }, kind: "message", notice: undefined }]);
  });

  it("keeps whether the app opens a sealed notice with the token, false when the body names none, and never answers it", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const flag = async (device: string) => {
      const { rows } = await backend.pool.query("SELECT push_sealed FROM api.devices WHERE device = $1", [Buffer.from(device, "base64url")]);
      return rows[0]?.push_sealed;
    };
    const sealed = await setToken(backend, ana, PHONE, apns(APNS_TOKEN, "production", true));
    expect(sealed.json).toEqual({ device: PHONE, service: "apns", environment: "production", at: backend.clock.now });
    expect(await flag(PHONE)).toBe(true);
    await setToken(backend, ana, PHONE, apns());
    expect(await flag(PHONE)).toBe(false);
    await setToken(backend, ana, LAPTOP, fcm(FCM_TOKEN, true));
    expect(await flag(LAPTOP)).toBe(true);
    expect((await setToken(backend, ana, LAPTOP, { ...fcm(), sealed: "yes" })).json).toEqual({ error: "invalid_request" });
    await removeToken(backend, ana, LAPTOP);
    expect(await flag(LAPTOP)).toBe(false);
    // The column is never true without a token (migration 0016).
    await expect(backend.pool.query("UPDATE api.devices SET push_sealed = true WHERE push_token IS NULL")).rejects.toThrow(/devices_push_sealed_with_token/);
  });

  it("refuses a device the newest head doesn't list, then a proof by another device, then a device with no registration", async () => {
    const backend = await started();
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [PHONE, LAPTOP, TABLET]);
    const ana = { user, account: new Uint8Array() };
    await backend.send(appWrite(backend, user.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" })));
    expect((await setToken(backend, ana, STRANGER, apns(), PHONE)).json).toEqual({ error: "unknown_device" });
    const other = await setToken(backend, ana, PHONE, apns(), LAPTOP);
    expect([other.status, other.json]).toEqual([403, { error: "wrong_device" }]);
    const unregistered = await setToken(backend, ana, TABLET, fcm());
    expect([unregistered.status, unregistered.json]).toEqual([409, { error: "not_registered" }]);
  });

  it("refuses a token without a request proof", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const bare = await backend.send(json("PUT", `/v1/devices/${PHONE}/push`, apns(), [bearer(ana.user.token)]));
    expect(bare.json).toEqual({ error: "proof_required" });
  });

  it("takes a token from any other registration that held it, another person's included, and from nowhere when refused", async () => {
    const apnsSender = new KeptSender();
    const backend = await started({ apns: apnsSender });
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    await setToken(backend, ana, PHONE, apns());
    // A refused setting changes nothing, the other registration's token included.
    await backend.send(appWrite(backend, ben.user.token, PHONE, json("PUT", `/v1/devices/${STRANGER}/push`, apns())));
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 1, sent: 1 });
    expect((await setToken(backend, ben, PHONE, apns())).status).toBe(200);
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 0, sent: 0 });
    expect((await notify(backend, ben, "message")).json).toEqual({ tokens: 1, sent: 1 });
  });
});

describe("put_push_token for an app of its own", () => {
  const StagingApp = "im.sylo.app.staging";
  const both = async (apnsSender: KeptSender) => {
    const backend = await startBackend({ devNames: ["dev-a", "dev-b"], push: { apns: apnsSender }, apnsApps: ["im.sylo.app", StagingApp] });
    backends.push(backend);
    return backend;
  };
  const appOf = async (backend: TestBackend, device: string) => {
    const { rows } = await backend.pool.query("SELECT push_app FROM api.devices WHERE device = $1", [Buffer.from(device, "base64url")]);
    return rows[0]?.push_app;
  };

  it("keeps the app a device names with its token, sends that device's notifications under it, and never answers it", async () => {
    const apnsSender = new KeptSender();
    const backend = await both(apnsSender);
    const ana = await person(backend, "dev-a", [PHONE, LAPTOP]);
    await backend.send(appWrite(backend, ana.user.token, LAPTOP, json("PUT", `/v1/devices/${LAPTOP}`, { platform: "ios" })));
    const answer = await setToken(backend, ana, PHONE, { ...apns(), app: StagingApp });
    expect([answer.status, answer.json]).toEqual([200, { device: PHONE, service: "apns", environment: "production", at: backend.clock.now }]);
    expect((await setToken(backend, ana, LAPTOP, apns(OTHER_APNS_TOKEN))).status).toBe(200);
    expect([await appOf(backend, PHONE), await appOf(backend, LAPTOP)]).toEqual([StagingApp, null]);
    await notify(backend, ana, "message");
    expect(apnsSender.sent.map((sent) => sent.target)).toEqual([
      { token: APNS_TOKEN, environment: "production", sealed: false, app: StagingApp },
      { token: OTHER_APNS_TOKEN, environment: "production", sealed: false },
    ]);
  });

  it("refuses an app the deployment does not list, before anything is written, and takes the default app by name", async () => {
    const backend = await both(new KeptSender());
    const ana = await person(backend, "dev-a");
    for (const app of ["im.sylo.app.other", "example.app", "im.sylo.app.staging.NoticeService"]) {
      const refused = await setToken(backend, ana, PHONE, { ...apns(), app });
      expect([app, refused.status, refused.json]).toEqual([app, 400, { error: "invalid_request" }]);
    }
    expect(await backend.pool.query("SELECT 1 FROM api.devices WHERE push_token IS NOT NULL")).toMatchObject({ rowCount: 0 });
    for (const app of ["", "sylo", "im.sylo.app/x", "a".repeat(160)]) {
      expect((await setToken(backend, ana, PHONE, { ...apns(), app })).status, app).toBe(400);
    }
    expect((await setToken(backend, ana, PHONE, { ...apns(), app: "im.sylo.app" })).status).toBe(200);
    expect(await appOf(backend, PHONE)).toBe("im.sylo.app");
  });

  it("takes only the default app where the deployment lists no other, as production does", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    expect((await setToken(backend, ana, PHONE, { ...apns(), app: StagingApp })).status).toBe(400);
    expect((await setToken(backend, ana, PHONE, apns())).status).toBe(200);
    expect(await appOf(backend, PHONE)).toBeNull();
  });

  it("takes no app with an FCM token, and forgets the app when the token is replaced by one that names none, removed, or dead", async () => {
    const apnsSender = new KeptSender();
    const backend = await both(apnsSender);
    const ana = await person(backend, "dev-a");
    expect((await setToken(backend, ana, LAPTOP, { ...fcm(), app: StagingApp })).status).toBe(400);
    await setToken(backend, ana, PHONE, { ...apns(), app: StagingApp });
    await setToken(backend, ana, PHONE, apns());
    expect(await appOf(backend, PHONE)).toBeNull();
    await setToken(backend, ana, PHONE, { ...apns(), app: StagingApp });
    await removeToken(backend, ana, PHONE);
    expect(await appOf(backend, PHONE)).toBeNull();
    await setToken(backend, ana, PHONE, { ...apns(), app: StagingApp });
    apnsSender.results.set(APNS_TOKEN, "dead");
    await notify(backend, ana, "message");
    expect(await appOf(backend, PHONE)).toBeNull();
  });

  it("takes what a backend from before the app was kept leaves behind: an app with no token, and an app beside another token", async () => {
    const apnsSender = new KeptSender();
    const fcmSender = new KeptSender();
    const backend = await startBackend({ devNames: ["dev-a", "dev-b"], push: { apns: apnsSender, fcm: fcmSender }, apnsApps: ["im.sylo.app", StagingApp] });
    backends.push(backend);
    const ana = await person(backend, "dev-a");
    const phone = Buffer.from(PHONE, "base64url");
    await setToken(backend, ana, PHONE, { ...apns(), app: StagingApp });
    // The older code's clear (a token moved away, removed or dead) names every column but the app, and must not fail.
    const olderClear = "UPDATE api.devices SET push_service = NULL, push_token = NULL, push_environment = NULL, push_at = NULL, push_sealed = false";
    await expect(backend.pool.query(`${olderClear} WHERE device = $1`, [phone])).resolves.toMatchObject({ rowCount: 1 });
    expect(await appOf(backend, PHONE)).toBe(StagingApp);
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 0, sent: 0 });
    // The older code's set of an FCM token leaves the app too: the token is sent to as any FCM token, with no app.
    await backend.pool.query(
      "UPDATE api.devices SET push_service = 'fcm', push_token = $2, push_environment = NULL, push_at = 1, push_sealed = false WHERE device = $1",
      [phone, FCM_TOKEN],
    );
    await notify(backend, ana, "message");
    expect(fcmSender.sent.map((sent) => sent.target)).toEqual([{ token: FCM_TOKEN, environment: undefined, sealed: false }]);
    expect(apnsSender.sent).toEqual([]);
    // Setting the token again, with or without an app, leaves the row as the body says.
    await setToken(backend, ana, PHONE, apns());
    expect(await appOf(backend, PHONE)).toBeNull();
  });

  it("keeps a token another app's topic was refused for: a failed send removes nothing", async () => {
    const apnsSender = new KeptSender();
    const backend = await both(apnsSender);
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, { ...apns(), app: StagingApp });
    apnsSender.results.set(APNS_TOKEN, "failed");
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 1, sent: 0 });
    expect(await appOf(backend, PHONE)).toBe(StagingApp);
  });
});

describe("put_push_token from two accounts at once", () => {
  // Rule 106: the token moves to the registration that set it last. Two people setting the same one at the same moment (a phone handed on
  // and signed in again while the old account still sets it) each hold only their own user's row, so the moves must still go one at a time.
  it("answers both, never a 500 from the token's unique index, and leaves the token with exactly one of them", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    for (let round = 0; round < 12; round++) {
      const token = `${round.toString(16).padStart(2, "0")}${"d4".repeat(31)}`;
      const answers = await Promise.all([setToken(backend, ana, PHONE, apns(token)), setToken(backend, ben, PHONE, apns(token))]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      const { rows } = await backend.pool.query("SELECT count(*)::int AS held FROM api.devices WHERE push_token = $1", [token]);
      expect(rows[0]).toEqual({ held: 1 });
    }
  });
});

describe("delete_push_token and delete_device", () => {
  it("removes a device's own token, and answers {} again when it holds none", async () => {
    const apnsSender = new KeptSender();
    const backend = await started({ apns: apnsSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    expect((await removeToken(backend, ana, PHONE)).json).toEqual({});
    expect((await removeToken(backend, ana, PHONE)).json).toEqual({});
    expect((await notify(backend, ana, "card")).json).toEqual({ tokens: 0, sent: 0 });
  });

  it("removes only by the device itself", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    expect((await removeToken(backend, ana, PHONE, LAPTOP)).json).toEqual({ error: "wrong_device" });
    expect((await removeToken(backend, ana, STRANGER, PHONE)).json).toEqual({ error: "unknown_device" });
    const bare = await backend.send({ method: "DELETE", target: `/v1/devices/${PHONE}/push`, headers: [bearer(ana.user.token)] });
    expect(bare.json).toEqual({ error: "proof_required" });
  });

  it("takes a lost device's token with its registration, which any listed device removes", async () => {
    const fcmSender = new KeptSender();
    const backend = await started({ fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, LAPTOP, fcm());
    await backend.send(appWrite(backend, ana.user.token, PHONE, { method: "DELETE", target: `/v1/devices/${LAPTOP}` }));
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 0, sent: 0 });
    expect(fcmSender.sent).toEqual([]);
  });
});

describe("post_notify", () => {
  it("sends the kind, and nothing else, to each token of a listed device through its service", async () => {
    const apnsSender = new KeptSender();
    const fcmSender = new KeptSender();
    const backend = await started({ apns: apnsSender, fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    await setToken(backend, ana, LAPTOP, fcm());
    const answer = await notify(backend, ana, "card");
    expect([answer.status, answer.json]).toEqual([200, { tokens: 2, sent: 2 }]);
    expect(apnsSender.sent).toEqual([{ target: { token: APNS_TOKEN, environment: "production", sealed: false }, kind: "card", notice: undefined }]);
    expect(fcmSender.sent).toEqual([{ target: { token: FCM_TOKEN, environment: undefined, sealed: false }, kind: "card", notice: undefined }]);
  });

  it("takes a task as a kind, sending only that and no id", async () => {
    const apnsSender = new KeptSender();
    const backend = await started({ apns: apnsSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    const answer = await notify(backend, ana, "task");
    expect([answer.status, answer.json]).toEqual([200, { tokens: 1, sent: 1 }]);
    expect(apnsSender.sent).toEqual([{ target: { token: APNS_TOKEN, environment: "production", sealed: false }, kind: "task", notice: undefined }]);
    expect((await notify(backend, ana, "tasks")).json).toEqual({ error: "invalid_request" });
  });

  it("sends a notice to a sealed token alone, and the fixed alert alone to any other", async () => {
    const apnsSender = new KeptSender();
    const fcmSender = new KeptSender();
    const backend = await started({ apns: apnsSender, fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    await setToken(backend, ana, LAPTOP, fcm(FCM_TOKEN, true));
    expect((await notify(backend, ana, "message", NOTICE)).json).toEqual({ tokens: 2, sent: 2 });
    expect(apnsSender.sent).toEqual([{ target: { token: APNS_TOKEN, environment: "production", sealed: false }, kind: "message", notice: undefined }]);
    expect(fcmSender.sent).toEqual([{ target: { token: FCM_TOKEN, environment: undefined, sealed: true }, kind: "message", notice: NOTICE }]);
    expect(backend.logged.find((line) => line.event === "notify")?.fields).toMatchObject({ tokens: 2, sealed: 1 });
    expect(JSON.stringify(backend.logged)).not.toContain(NOTICE.envelope);
    expect(JSON.stringify(backend.logged)).not.toContain(NOTICE.id);
  });

  it("sends a sealed token the fixed alert alone when the ask carries no notice", async () => {
    const fcmSender = new KeptSender();
    const backend = await started({ fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, LAPTOP, fcm(FCM_TOKEN, true));
    await notify(backend, ana, "card");
    expect(fcmSender.sent).toEqual([{ target: { token: FCM_TOKEN, environment: undefined, sealed: true }, kind: "card", notice: undefined }]);
  });

  it("refuses a notice that is not a 16-byte id and an envelope of at most 3072 characters, and one with words beside it", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const refused = async (notice: unknown) => (await notify(backend, ana, "message", notice)).json;
    expect(await refused({ ...NOTICE, envelope: "A".repeat(3072) })).toEqual({ tokens: 0, sent: 0 });
    expect(await refused({ ...NOTICE, envelope: "A".repeat(3076) })).toEqual({ error: "invalid_request" });
    expect(await refused({ ...NOTICE, envelope: "" })).toEqual({ error: "invalid_request" });
    expect(await refused({ ...NOTICE, id: "AQEB" })).toEqual({ error: "invalid_request" });
    expect(await refused({ ...NOTICE, text: "hi" })).toEqual({ error: "invalid_request" });
    expect(await refused({ envelope: NOTICE.envelope })).toEqual({ error: "invalid_request" });
  });

  it("sends nothing to a device the newest head no longer lists", async () => {
    const apnsSender = new KeptSender();
    const fcmSender = new KeptSender();
    const backend = await started({ apns: apnsSender, fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    await setToken(backend, ana, LAPTOP, fcm());
    await postHead(backend, ana.user.token, fakeHead({ seq: 1, devices: [PHONE], salt: "dev-a" }));
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 1, sent: 1 });
    expect(fcmSender.sent).toEqual([]);
  });

  it("removes a token its service calls dead, and keeps one that only failed", async () => {
    const apnsSender = new KeptSender();
    const fcmSender = new KeptSender();
    const backend = await started({ apns: apnsSender, fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    await setToken(backend, ana, LAPTOP, fcm());
    apnsSender.results.set(APNS_TOKEN, "dead");
    fcmSender.results.set(FCM_TOKEN, "failed");
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 2, sent: 0 });
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 1, sent: 0 });
    expect(apnsSender.sent).toHaveLength(1);
    expect(fcmSender.sent).toHaveLength(2);
  });

  it("keeps the tokens of a service this environment has no credentials for, sending them nothing", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 1, sent: 0 });
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 1, sent: 0 });
  });

  it("logs counts and the kind, never a token or a device", async () => {
    const apnsSender = new KeptSender();
    const backend = await started({ apns: apnsSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    await notify(backend, ana, "message");
    expect(backend.logged.find((line) => line.event === "notify")?.fields).toEqual({ kind: "message", tokens: 1, sent: 1, dead: 0, off: 0, sealed: 0 });
    const lines = JSON.stringify(backend.logged);
    expect(lines).not.toContain(APNS_TOKEN);
    expect(lines).not.toContain(PHONE);
  });

  it("is the edge's alone, and takes a kind and nothing else", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const fromApp = await backend.send(json("POST", "/v1/notify", { kind: "message" }, [bearer(ana.user.token)]));
    expect([fromApp.status, fromApp.json]).toEqual([403, { error: "caller_not_allowed" }]);
    const worded = serviceRequest(backend, {
      method: "POST",
      target: "/v1/notify",
      account: ana.account,
      body: JSON.stringify({ kind: "message", text: "hi" }),
    });
    expect((await backend.send(worded)).json).toEqual({ error: "invalid_request" });
  });

  it("sends a `people` ask its fixed words alone, and refuses one with a notice, sending nothing", async () => {
    const [apnsSender, fcmSender] = [new KeptSender(), new KeptSender()];
    const backend = await started({ apns: apnsSender, fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, apns());
    await setToken(backend, ana, LAPTOP, { service: "fcm", token: FCM_TOKEN, sealed: true });
    const noticed = serviceRequest(backend, {
      method: "POST",
      target: "/v1/notify",
      account: ana.account,
      body: JSON.stringify({ kind: "people", notice: { id: "AQEBAQEBAQEBAQEBAQEBAQ", envelope: "c2VhbGVk" } }),
    });
    expect((await backend.send(noticed)).json).toEqual({ error: "invalid_request" });
    expect([...apnsSender.sent, ...fcmSender.sent]).toEqual([]);
    expect((await notify(backend, ana, "people")).json).toEqual({ tokens: 2, sent: 2 });
    for (const { sent } of [apnsSender, fcmSender]) {
      expect(sent.map(({ kind, notice }) => ({ kind, notice }))).toEqual([{ kind: "people", notice: undefined }]);
    }
  });

  it("refuses the kinds rule 189 reserves for other people, and the backend's own, sending nothing", async () => {
    const fcmSender = new KeptSender();
    const backend = await started({ fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    expect((await setToken(backend, ana, PHONE, { service: "fcm", token: FCM_TOKEN, sealed: true })).status).toBe(200);
    for (const kind of ["ask", "group", "keys", "login", "device", "join", "review"]) {
      expect((await notify(backend, ana, kind)).json).toEqual({ error: "invalid_request" });
    }
    expect(fcmSender.sent).toEqual([]);
  });
});

describe("post_notify of a chat's alert (rule 238)", () => {
  const Alert = Buffer.alloc(2304, 5).toString("base64url");
  const tell = (backend: TestBackend, who: Person, body: unknown = { kind: "chat", alert: Alert }) =>
    backend.send(serviceRequest(backend, { method: "POST", target: "/v1/notify", account: who.account, body: JSON.stringify(body) }));
  const flags = async (backend: TestBackend) =>
    (await backend.pool.query("SELECT push_chats FROM api.devices WHERE push_token IS NOT NULL ORDER BY device")).rows.map((row) => row.push_chats);

  it("goes, as its sender sealed it, to the tokens whose app opens one, and any other gets nothing at all", async () => {
    const [apnsSender, fcmSender] = [new KeptSender(), new KeptSender()];
    const backend = await started({ apns: apnsSender, fcm: fcmSender });
    const ana = await person(backend, "dev-a", [PHONE, LAPTOP, TABLET]);
    expect((await setToken(backend, ana, PHONE, { ...apns(), sealed: true, chats: true })).status).toBe(200);
    expect((await setToken(backend, ana, LAPTOP, { ...fcm(), chats: true })).status).toBe(200);
    // An app from before chats, which opens your Sylo's notices and would draw this as something it isn't.
    expect((await setToken(backend, ana, TABLET, apns(OTHER_APNS_TOKEN, "production", true))).status).toBe(200);
    expect((await tell(backend, ana)).json).toEqual({ tokens: 2, sent: 2 });
    expect(apnsSender.sent).toEqual([{ target: { token: APNS_TOKEN, environment: "production", sealed: true }, kind: "chat", notice: { alert: Alert } }]);
    expect(fcmSender.sent).toEqual([{ target: { token: FCM_TOKEN, environment: undefined, sealed: false }, kind: "chat", notice: { alert: Alert } }]);
    // Your Sylo's own go to all three, as before.
    expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 3, sent: 3 });
  });

  it("keeps the flag with the token: as the last body said, false when it named none, never answered, and gone with the token", async () => {
    const fcmSender = new KeptSender();
    const backend = await started({ fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    const set = await setToken(backend, ana, PHONE, { ...fcm(), chats: true });
    expect(set.json).toEqual({ device: PHONE, service: "fcm", at: backend.clock.now });
    expect(await flags(backend)).toEqual([true]);
    await setToken(backend, ana, PHONE, fcm());
    expect(await flags(backend)).toEqual([false]);
    expect((await tell(backend, ana)).json).toEqual({ tokens: 0, sent: 0 });
    await setToken(backend, ana, PHONE, { ...fcm(), chats: true });
    // The token moves to another registration, which says nothing of chats.
    await setToken(backend, ana, LAPTOP, fcm());
    const { rows } = await backend.pool.query("SELECT push_chats FROM api.devices");
    expect(rows.map((row) => row.push_chats)).toEqual([false, false]);
    await setToken(backend, ana, LAPTOP, { ...fcm(), chats: true });
    await removeToken(backend, ana, LAPTOP);
    expect((await backend.pool.query("SELECT push_chats FROM api.devices")).rows.map((row) => row.push_chats)).toEqual([false, false]);
    expect(fcmSender.sent).toEqual([]);
  });

  it("takes what a backend from before the flag leaves behind: a flag with no token", async () => {
    const backend = await started({ fcm: new KeptSender() });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, { ...fcm(), chats: true });
    await backend.pool.query("UPDATE api.devices SET push_service = NULL, push_token = NULL, push_at = NULL WHERE push_token IS NOT NULL");
    expect((await tell(backend, ana)).json).toEqual({ tokens: 0, sent: 0 });
  });

  it("goes to no device the newest head no longer lists, and takes a dead token away with its flag", async () => {
    const fcmSender = new KeptSender();
    const backend = await started({ fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, { ...fcm("phone"), chats: true });
    await setToken(backend, ana, LAPTOP, { ...fcm("laptop"), chats: true });
    fcmSender.results.set("laptop", "dead");
    expect((await tell(backend, ana)).json).toEqual({ tokens: 2, sent: 1 });
    expect(await flags(backend)).toEqual([true]);
    await setToken(backend, ana, LAPTOP, { ...fcm("laptop"), chats: true });
    fcmSender.sent.length = 0;
    await postHead(backend, ana.user.token, fakeHead({ seq: 1, devices: [LAPTOP], salt: "dev-a" }));
    await tell(backend, ana);
    expect(fcmSender.sent.map(({ target }) => target.token)).toEqual(["laptop"]);
  });

  it("is the edge's alone, takes nothing beside the alert, and refuses any other size, sending nothing", async () => {
    const fcmSender = new KeptSender();
    const backend = await started({ fcm: fcmSender });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, { ...fcm(), sealed: true, chats: true });
    for (const body of [
      { kind: "chat" },
      { kind: "chat", alert: Buffer.alloc(2303).toString("base64url") },
      { kind: "chat", alert: Buffer.alloc(2305).toString("base64url") },
      { kind: "chat", alert: Alert, notice: NOTICE },
      { kind: "chat", alert: Alert, from: Buffer.from(ana.account).toString("base64url") },
      { kind: "message", alert: Alert },
    ]) {
      const answer = await tell(backend, ana, body);
      expect([answer.status, answer.json]).toEqual([400, { error: "invalid_request" }]);
    }
    const app = appWrite(backend, ana.user.token, PHONE, json("POST", "/v1/notify", { kind: "chat", alert: Alert }));
    expect((await backend.send(app)).json).toEqual({ error: "caller_not_allowed" });
    expect(fcmSender.sent).toEqual([]);
  });

  it("logs the kind and counts, and no byte of the alert, no token and no device", async () => {
    const backend = await started({ fcm: new KeptSender() });
    const ana = await person(backend, "dev-a");
    await setToken(backend, ana, PHONE, { ...fcm(), chats: true });
    await setToken(backend, ana, LAPTOP, apns());
    await tell(backend, ana);
    expect(backend.logged.filter((line) => line.event === "notify").map((line) => line.fields)).toEqual([
      { kind: "chat", tokens: 1, sent: 1, dead: 0, off: 0, sealed: 1 },
    ]);
    const lines = JSON.stringify(backend.logged);
    for (const secret of [Alert.slice(0, 40), FCM_TOKEN, PHONE, LAPTOP]) {
      expect(lines).not.toContain(secret);
    }
  });

  it.each(["production", "standalone"] as const)(
    "is refused on a %s deployment, where no chat is open, and an app's token is taken all the same",
    async (deployment) => {
      const fcmSender = new KeptSender();
      const backend = await startBackend({ deployment, push: { fcm: fcmSender } });
      backends.push(backend);
      const user = await emailSignIn(backend, "ana@example.com");
      const account = await enroll(backend, user, [PHONE], "ana");
      const ana = { user, account };
      await backend.send(appWrite(backend, user.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" })));
      expect((await setToken(backend, ana, PHONE, { ...fcm(), chats: true })).status).toBe(200);
      const answer = await tell(backend, ana);
      expect([answer.status, answer.json]).toEqual([400, { error: "invalid_request" }]);
      expect(fcmSender.sent).toEqual([]);
      expect((await notify(backend, ana, "message")).json).toEqual({ tokens: 1, sent: 1 });
    },
  );
});
