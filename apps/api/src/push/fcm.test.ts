// The FCM sender against a fake Google: the OAuth assertion's claims and signature, the access token kept and renewed, the message each
// notification sends, and what FCM's answers make of a token.
import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "../log.ts";
import { FCM_SCOPE, type FcmConfig, fcmSender } from "./fcm.ts";
import { ALERTS, collapseKey, fcmLocKey, fcmMessage, type NotifyKind } from "./notifications.ts";

const TOKEN_URL = "https://oauth.example.invalid/token";
const ORIGIN = "https://fcm.example.invalid";
const REGISTRATION = "c9Xq-2:APA91bH_registration";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const CONFIG: FcmConfig = { projectId: "sylo-test-1", clientEmail: "push@sylo-test-1.iam.example.invalid", key: privateKey, keyId: "0123abcd" };

interface Call {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** Google's token endpoint and FCM, answering each message with `message` and handing out numbered access tokens. */
function fakeGoogle() {
  const calls: Call[] = [];
  const state = {
    issued: 0,
    token: { status: 200 } as { status: number },
    message: { status: 200, body: {} as unknown } as { status: number; body: unknown },
    down: false as boolean,
  };
  const fetchFn: typeof fetch = async (input, init) => {
    if (state.down) {
      throw new TypeError("fetch failed");
    }
    const url = String(input);
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: String(init?.body) });
    if (url === TOKEN_URL) {
      state.issued += 1;
      return Response.json(
        state.token.status === 200 ? { access_token: `access-${state.issued}`, expires_in: 3600, token_type: "Bearer" } : { error: "invalid_grant" },
        {
          status: state.token.status,
        },
      );
    }
    return Response.json(state.message.body, { status: state.message.status });
  };
  return { calls, state, fetchFn };
}

function sender(google: ReturnType<typeof fakeGoogle>, clock: { now: number }, logged: { event: LogEvent; fields: LogFields }[] = []) {
  return fcmSender(
    CONFIG,
    { event: (event, fields = {}) => logged.push({ event, fields }) },
    { fetch: google.fetchFn, now: () => clock.now, tokenUrl: TOKEN_URL, origin: ORIGIN },
  );
}

function unregistered(code = "UNREGISTERED") {
  return {
    error: {
      code: 404,
      message: `Requested entity was not found: ${REGISTRATION}`,
      status: "NOT_FOUND",
      details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: code }],
    },
  };
}

describe("fcmSender", () => {
  it("asks Google for an access token with an assertion our service account signed, for the messaging scope alone", async () => {
    const google = fakeGoogle();
    await sender(google, { now: 1_790_000_000_500 }).send({ token: REGISTRATION, environment: undefined, sealed: false }, "message");
    const [tokenCall] = google.calls;
    expect(tokenCall?.url).toBe(TOKEN_URL);
    expect(tokenCall?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(tokenCall?.body);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header = "", claims = "", signature = ""] = (form.get("assertion") ?? "").split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString("utf8"))).toEqual({ alg: "RS256", typ: "JWT", kid: "0123abcd" });
    expect(JSON.parse(Buffer.from(claims, "base64url").toString("utf8"))).toEqual({
      iss: CONFIG.clientEmail,
      scope: FCM_SCOPE,
      aud: TOKEN_URL,
      iat: 1_790_000_000,
      exp: 1_790_003_600,
    });
    expect(verify("sha256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("sends each notification as an FCM message holding the kind's fixed alert and nothing else", async () => {
    const google = fakeGoogle();
    expect(await sender(google, { now: 0 }).send({ token: REGISTRATION, environment: undefined, sealed: false }, "card")).toBe("sent");
    const message = google.calls[1];
    expect(message?.url).toBe(`${ORIGIN}/v1/projects/sylo-test-1/messages:send`);
    expect(message?.headers.authorization).toBe("Bearer access-1");
    expect(JSON.parse(message?.body ?? "")).toEqual({
      message: {
        token: REGISTRATION,
        notification: { body: "Your Sylo needs you" },
        data: { kind: "card" },
        android: { priority: "HIGH", collapse_key: "sylo", notification: { tag: "sylo", body_loc_key: "sylo_alert_card" } },
      },
    });
  });

  it("sends a task's fixed alert under the same collapse key as a message's", async () => {
    const google = fakeGoogle();
    expect(await sender(google, { now: 0 }).send({ token: REGISTRATION, environment: undefined, sealed: false }, "task")).toBe("sent");
    expect(JSON.parse(google.calls[1]?.body ?? "")).toEqual({
      message: {
        token: REGISTRATION,
        notification: { body: "Your Sylo finished a task" },
        data: { kind: "task" },
        android: { priority: "HIGH", collapse_key: "sylo", notification: { tag: "sylo", body_loc_key: "sylo_alert_task" } },
      },
    });
  });

  it("sends a sealed target with a notice a data-only message: no notification block, no collapse key, the id and envelope beside the kind", async () => {
    const google = fakeGoogle();
    const notice = { id: "AQEBAQEBAQEBAQEBAQEBAQ", envelope: "A".repeat(3072) };
    expect(await sender(google, { now: 0 }).send({ token: REGISTRATION, environment: undefined, sealed: true }, "message", notice)).toBe("sent");
    const body = google.calls[1]?.body ?? "";
    expect(JSON.parse(body)).toEqual({
      message: { token: REGISTRATION, data: { kind: "message", nid: notice.id, notice: notice.envelope }, android: { priority: "HIGH", ttl: "3600s" } },
    });
    // FCM refuses data past 4096 bytes: the largest envelope leaves room.
    expect(Buffer.byteLength(JSON.stringify(JSON.parse(body).message.data))).toBeLessThan(4096);
  });

  it("sends a chat's alert as data only, at high priority and kept an hour, with no collapse key and nothing for Google to draw (rule 238)", async () => {
    const google = fakeGoogle();
    const alert = "A".repeat(3072);
    const send = sender(google, { now: 0 });
    for (const sealed of [true, false]) {
      expect(await send.send({ token: REGISTRATION, environment: undefined, sealed }, "chat", { alert })).toBe("sent");
    }
    const body = google.calls[1]?.body ?? "";
    expect(JSON.parse(body)).toEqual({
      message: { token: REGISTRATION, data: { kind: "chat", alert }, android: { priority: "HIGH", ttl: "3600s" } },
    });
    expect(google.calls[2]?.body).toBe(body);
    expect(Buffer.byteLength(JSON.stringify(JSON.parse(body).message.data))).toBeLessThan(4096);
  });

  it("sends an unsealed target exactly the fixed alert even when a notice is at hand", async () => {
    const google = fakeGoogle();
    const notice = { id: "AQEBAQEBAQEBAQEBAQEBAQ", envelope: "c2VhbGVk" };
    await sender(google, { now: 0 }).send({ token: REGISTRATION, environment: undefined, sealed: false }, "message", notice);
    expect(JSON.parse(google.calls[1]?.body ?? "")).toEqual({
      message: {
        token: REGISTRATION,
        notification: { body: "Your Sylo has a message" },
        data: { kind: "message" },
        android: { priority: "HIGH", collapse_key: "sylo", notification: { tag: "sylo", body_loc_key: "sylo_alert_message" } },
      },
    });
    expect(google.calls[1]?.body).not.toContain(notice.envelope);
  });

  it("sends a sealed target with no notice the fixed alert alone", async () => {
    const google = fakeGoogle();
    await sender(google, { now: 0 }).send({ token: REGISTRATION, environment: undefined, sealed: true }, "card");
    expect(JSON.parse(google.calls[1]?.body ?? "")).toMatchObject({ message: { notification: { body: "Your Sylo needs you" }, data: { kind: "card" } } });
  });

  it("keeps an access token until a minute before it ends, then asks for another", async () => {
    const google = fakeGoogle();
    const clock = { now: 0 };
    const send = sender(google, clock);
    await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message");
    clock.now += 58 * 60_000;
    await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message");
    clock.now += 2 * 60_000;
    await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message");
    expect(google.calls.map((call) => (call.url === TOKEN_URL ? "token" : call.headers.authorization))).toEqual([
      "token",
      "Bearer access-1",
      "Bearer access-1",
      "token",
      "Bearer access-2",
    ]);
  });

  it("asks for one access token for notifications sent at once", async () => {
    const google = fakeGoogle();
    const send = sender(google, { now: 0 });
    await Promise.all([1, 2, 3].map(() => send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")));
    expect(google.state.issued).toBe(1);
  });

  it("calls a token dead only on FCM's own UNREGISTERED, never on a bare 404", async () => {
    const google = fakeGoogle();
    const send = sender(google, { now: 0 });
    google.state.message = { status: 404, body: unregistered() };
    expect(await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")).toBe("dead");
    google.state.message = { status: 404, body: { error: { code: 404, status: "NOT_FOUND" } } };
    expect(await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")).toBe("failed");
    google.state.message = { status: 400, body: unregistered("INVALID_ARGUMENT") };
    expect(await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")).toBe("failed");
  });

  it("asks for a new access token after FCM refuses the last one", async () => {
    const google = fakeGoogle();
    const send = sender(google, { now: 0 });
    google.state.message = { status: 401, body: { error: { code: 401, status: "UNAUTHENTICATED" } } };
    expect(await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")).toBe("failed");
    google.state.message = { status: 200, body: { name: "projects/sylo-test-1/messages/1" } };
    expect(await send.send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")).toBe("sent");
    expect(google.state.issued).toBe(2);
  });

  it("fails without throwing when Google refuses the assertion or can't be reached, and logs no token", async () => {
    const google = fakeGoogle();
    const logged: { event: LogEvent; fields: LogFields }[] = [];
    google.state.token = { status: 400 };
    expect(await sender(google, { now: 0 }, logged).send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")).toBe("failed");
    google.state.down = true;
    expect(await sender(google, { now: 0 }, logged).send({ token: REGISTRATION, environment: undefined, sealed: false }, "message")).toBe("failed");
    google.state.down = false;
    google.state.token = { status: 200 };
    google.state.message = { status: 404, body: unregistered() };
    await sender(google, { now: 0 }, logged).send({ token: REGISTRATION, environment: undefined, sealed: false }, "message");
    expect(logged.at(-1)).toEqual({
      event: "push.sent",
      fields: expect.objectContaining({ service: "fcm", status: 404, reason: "UNREGISTERED", outcome: "dead" }),
    });
    expect(JSON.stringify(logged)).not.toContain(REGISTRATION);
    expect(JSON.stringify(logged)).not.toContain("access-");
  });
});

describe("an FCM notification in the phone's language", () => {
  it("names every kind's words by the string resource that holds them, beside the English body", () => {
    // A chat's has no words of Google's to draw: it is data only (rule 238).
    for (const kind of (Object.keys(ALERTS) as NotifyKind[]).filter((each) => each !== "chat")) {
      const { message } = JSON.parse(fcmMessage(REGISTRATION, kind));
      expect(message.notification).toEqual({ body: ALERTS[kind] });
      expect(message.android.notification).toEqual({ tag: collapseKey(kind), body_loc_key: `sylo_alert_${kind}` });
      expect(fcmLocKey(kind)).toBe(`sylo_alert_${kind}`);
    }
  });

  it("names no resource in a sealed notice's data-only message: the phone draws its words itself", () => {
    const { message } = JSON.parse(fcmMessage(REGISTRATION, "message", { id: "AQEBAQEBAQEBAQEBAQEBAQ", envelope: "c2VhbGVk" }));
    expect(JSON.stringify(message)).not.toContain("loc_key");
  });

  it("sends the people kinds under a collapse key of their own", async () => {
    const google = fakeGoogle();
    await sender(google, { now: 0 }).send({ token: REGISTRATION, environment: undefined, sealed: true }, "people");
    expect(JSON.parse(google.calls[1]?.body ?? "")).toEqual({
      message: {
        token: REGISTRATION,
        notification: { body: "Someone sent you something" },
        data: { kind: "people" },
        android: { priority: "HIGH", collapse_key: "sylo-people", notification: { tag: "sylo-people", body_loc_key: "sylo_alert_people" } },
      },
    });
  });
});
