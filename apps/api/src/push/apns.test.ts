// The APNs sender against fake APNs servers over HTTP/2 (cleartext here, TLS to Apple): what each request carries, the provider token's claims
// and signature, which environment a token goes to, and what Apple's answers make of a token.
import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { createServer, type Http2Server, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "../log.ts";
import { apnsSender } from "./apns.ts";
import { ALERTS, type ApnsEnvironment, apnsLocKey, apnsPayload, type NotifyKind, type PushSender } from "./notifications.ts";

const TOKEN = "0a".repeat(32);
const KEY_ID = "ABC123DEFG";
const TEAM_ID = "TEAM456789";

interface Received {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

interface FakeApns {
  readonly origin: string;
  readonly received: Received[];
  /** What the next requests are answered: a status and Apple's reason, if any. */
  answer: { status: number; reason?: string };
}

const servers: Http2Server[] = [];
const senders: PushSender[] = [];
afterEach(async () => {
  for (const made of senders.splice(0)) {
    made.close();
  }
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function fakeApns(): Promise<FakeApns> {
  const server = createServer();
  servers.push(server);
  const fake: FakeApns = { origin: "", received: [], answer: { status: 200 } };
  server.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      fake.received.push({ headers, body: Buffer.concat(chunks).toString("utf8") });
      const { status, reason } = fake.answer;
      stream.respond({ ":status": status, "apns-id": "00000000-0000-0000-0000-000000000000" });
      stream.end(reason === undefined ? undefined : JSON.stringify({ reason }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(fake, { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
}

function keyPair(): { readonly privateKey: KeyObject; readonly publicKey: KeyObject } {
  return generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

function sender(origins: Record<ApnsEnvironment, string>, key: KeyObject, clock: { now: number }, logged: { event: LogEvent; fields: LogFields }[] = []) {
  const made = apnsSender(
    { keyId: KEY_ID, teamId: TEAM_ID, key, topic: "im.sylo.app", apps: ["im.sylo.app", "im.sylo.app.staging"] },
    { event: (event, fields = {}) => logged.push({ event, fields }) },
    { origins, now: () => clock.now, timeoutMs: 2000 },
  );
  senders.push(made);
  return made;
}

function jwtOf(received: Received): { readonly header: unknown; readonly claims: unknown; readonly input: string; readonly signature: Buffer } {
  const [scheme, token = ""] = String(received.headers.authorization).split(" ");
  expect(scheme).toBe("bearer");
  const [header = "", claims = "", signature = ""] = token.split(".");
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
    claims: JSON.parse(Buffer.from(claims, "base64url").toString("utf8")),
    input: `${header}.${claims}`,
    signature: Buffer.from(signature, "base64url"),
  };
}

describe("apnsSender", () => {
  it("posts a notification holding the kind's fixed alert and nothing else, signed with a provider token from our key", async () => {
    const apns = await fakeApns();
    const { privateKey, publicKey } = keyPair();
    const clock = { now: 1_790_000_000_123 };
    expect(
      await sender({ production: apns.origin, development: apns.origin }, privateKey, clock).send(
        { token: TOKEN, environment: "production", sealed: false },
        "message",
      ),
    ).toBe("sent");
    const [received] = apns.received;
    if (received === undefined) {
      throw new Error("nothing reached APNs");
    }
    expect(received.headers).toMatchObject({
      ":method": "POST",
      ":path": `/3/device/${TOKEN}`,
      "apns-topic": "im.sylo.app",
      "apns-push-type": "alert",
      "apns-priority": "10",
      "apns-collapse-id": "sylo",
    });
    expect(JSON.parse(received.body)).toEqual({
      aps: { alert: { body: "Your Sylo has a message", "loc-key": "Your Sylo has a message" }, sound: "default" },
      kind: "message",
    });
    const jwt = jwtOf(received);
    expect(jwt.header).toEqual({ alg: "ES256", kid: KEY_ID });
    expect(jwt.claims).toEqual({ iss: TEAM_ID, iat: 1_790_000_000 });
    expect(jwt.signature).toHaveLength(64);
    expect(verify("sha256", Buffer.from(jwt.input), { key: publicKey, dsaEncoding: "ieee-p1363" }, jwt.signature)).toBe(true);
  });

  it("sends a card's own alert", async () => {
    const apns = await fakeApns();
    await sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 }).send(
      { token: TOKEN, environment: "production", sealed: false },
      "card",
    );
    expect(JSON.parse(apns.received[0]?.body ?? "")).toEqual({
      aps: { alert: { body: "Your Sylo needs you", "loc-key": "Your Sylo needs you" }, sound: "default" },
      kind: "card",
    });
  });

  it("sends a sealed target with a notice the same alert and sound, mutable content, and the id and envelope beside aps, within Apple's 4096 bytes", async () => {
    const apns = await fakeApns();
    const notice = { id: "AQEBAQEBAQEBAQEBAQEBAQ", envelope: "A".repeat(3072) };
    await sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 }).send(
      { token: TOKEN, environment: "production", sealed: true },
      "message",
      notice,
    );
    const body = apns.received[0]?.body ?? "";
    expect(JSON.parse(body)).toEqual({
      aps: { alert: { body: "Your Sylo has a message", "loc-key": "Your Sylo has a message" }, sound: "default", "mutable-content": 1 },
      kind: "message",
      nid: notice.id,
      notice: notice.envelope,
    });
    expect(Buffer.byteLength(body)).toBeLessThan(4096);
    // Kept an hour at most, as FCM keeps it.
    expect(apns.received[0]?.headers["apns-expiration"]).toBe("3600");
  });

  it("sends an unsealed target, or a sealed one with no notice, exactly the fixed alert", async () => {
    const apns = await fakeApns();
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 });
    await send.send({ token: TOKEN, environment: "production", sealed: false }, "message", { id: "AQEBAQEBAQEBAQEBAQEBAQ", envelope: "c2VhbGVk" });
    await send.send({ token: TOKEN, environment: "production", sealed: true }, "message");
    const plain = { aps: { alert: { body: "Your Sylo has a message", "loc-key": "Your Sylo has a message" }, sound: "default" }, kind: "message" };
    expect(apns.received.map((each) => JSON.parse(each.body))).toEqual([plain, plain]);
    expect(apns.received.map((each) => each.headers["apns-expiration"])).toEqual([undefined, undefined]);
  });

  it("sends a chat's alert beside its fixed words, with nothing Apple could replace it by or count, kept an hour (rule 238)", async () => {
    const apns = await fakeApns();
    const alert = "A".repeat(3072);
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 });
    // Whether the app opens a sealed notice says nothing of a chat's alert: the caller picks the tokens that take one.
    for (const sealed of [true, false]) {
      expect(await send.send({ token: TOKEN, environment: "production", sealed }, "chat", { alert })).toBe("sent");
    }
    const [first, second] = apns.received;
    expect(JSON.parse(first?.body ?? "")).toEqual({
      aps: { alert: { body: "New message", "loc-key": "New message" }, sound: "default", "mutable-content": 1 },
      kind: "chat",
      alert,
    });
    expect(second?.body).toBe(first?.body);
    expect(Buffer.byteLength(first?.body ?? "")).toBeLessThan(4096);
    expect(first?.headers).toMatchObject({ "apns-expiration": "3600", "apns-priority": "10", "apns-push-type": "alert", "apns-topic": "im.sylo.app" });
    expect(Object.keys(first?.headers ?? {})).not.toContain("apns-collapse-id");
  });

  it("sends a task's own alert, collapsing with the others", async () => {
    const apns = await fakeApns();
    await sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 }).send(
      { token: TOKEN, environment: "production", sealed: false },
      "task",
    );
    expect(JSON.parse(apns.received[0]?.body ?? "")).toEqual({
      aps: { alert: { body: "Your Sylo finished a task", "loc-key": "Your Sylo finished a task" }, sound: "default" },
      kind: "task",
    });
  });

  it("sends a development token to the development environment's address, and a production one to production's", async () => {
    const production = await fakeApns();
    const development = await fakeApns();
    const apns = sender({ production: production.origin, development: development.origin }, keyPair().privateKey, { now: 0 });
    await apns.send({ token: TOKEN, environment: "development", sealed: false }, "message");
    await apns.send({ token: TOKEN, environment: "production", sealed: false }, "message");
    expect([production.received.length, development.received.length]).toEqual([1, 1]);
  });

  it("keeps a provider token for 50 minutes, then signs a new one", async () => {
    const apns = await fakeApns();
    const clock = { now: 1_790_000_000_000 };
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, clock);
    await send.send({ token: TOKEN, environment: "production", sealed: false }, "message");
    clock.now += 49 * 60_000;
    await send.send({ token: TOKEN, environment: "production", sealed: false }, "message");
    clock.now += 60_000;
    await send.send({ token: TOKEN, environment: "production", sealed: false }, "message");
    const tokens = apns.received.map((received) => received.headers.authorization);
    expect(tokens[1]).toBe(tokens[0]);
    expect(tokens[2]).not.toBe(tokens[1]);
    expect(jwtOf(apns.received[2] as Received).claims).toEqual({ iss: TEAM_ID, iat: 1_790_000_000 + 50 * 60 });
  });

  it("signs a new provider token after Apple says the last one expired", async () => {
    const apns = await fakeApns();
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 });
    apns.answer = { status: 403, reason: "ExpiredProviderToken" };
    expect(await send.send({ token: TOKEN, environment: "production", sealed: false }, "message")).toBe("failed");
    apns.answer = { status: 200 };
    await send.send({ token: TOKEN, environment: "production", sealed: false }, "message");
    expect(apns.received[1]?.headers.authorization).not.toBe(apns.received[0]?.headers.authorization);
  });

  it.for([
    [410, "Unregistered", "dead"],
    [400, "BadDeviceToken", "dead"],
    // biome-ignore lint/security/noSecrets: one of Apple's reasons, not a secret.
    [400, "DeviceTokenNotForTopic", "failed"],
    [429, "TooManyRequests", "failed"],
    [500, "InternalServerError", "failed"],
  ] as const)("answers %i %s as %s", async ([status, reason, outcome]) => {
    const apns = await fakeApns();
    apns.answer = { status, reason };
    expect(
      await sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 }).send(
        { token: TOKEN, environment: "production", sealed: false },
        "message",
      ),
    ).toBe(outcome);
  });

  it("names the app a token's registration named as the topic, and the default app for a token that named none", async () => {
    const apns = await fakeApns();
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 });
    expect(await send.send({ token: TOKEN, environment: "production", sealed: false, app: "im.sylo.app.staging" }, "message")).toBe("sent");
    expect(await send.send({ token: TOKEN, environment: "production", sealed: false }, "message")).toBe("sent");
    expect(await send.send({ token: TOKEN, environment: "production", sealed: false, app: "im.sylo.app" }, "message")).toBe("sent");
    expect(apns.received.map((each) => each.headers["apns-topic"])).toEqual(["im.sylo.app.staging", "im.sylo.app", "im.sylo.app"]);
  });

  it("sends nothing under an app the deployment does not list, and leaves the token", async () => {
    const apns = await fakeApns();
    const logged: { event: LogEvent; fields: LogFields }[] = [];
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 }, logged);
    expect(await send.send({ token: TOKEN, environment: "production", sealed: false, app: "im.sylo.app.other" }, "message")).toBe("failed");
    expect(apns.received).toEqual([]);
    expect(logged).toEqual([{ event: "push.sent", fields: expect.objectContaining({ service: "apns", reason: "app_not_listed", outcome: "failed" }) }]);
  });

  it.for([
    // biome-ignore lint/security/noSecrets: one of Apple's reasons, not a secret.
    "DeviceTokenNotForTopic",
    "BadTopic",
    "TopicDisallowed",
  ] as const)("leaves a token Apple refused for its topic (%s), asking Apple once for the notification and never again for it", async (reason) => {
    const apns = await fakeApns();
    apns.answer = { status: 400, reason };
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 });
    expect(await send.send({ token: TOKEN, environment: "production", sealed: false, app: "im.sylo.app.staging" }, "message")).toBe("failed");
    expect(apns.received).toHaveLength(1);
  });

  it("fails without throwing when APNs can't be reached, and logs no token", async () => {
    const apns = await fakeApns();
    const origin = apns.origin;
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const logged: { event: LogEvent; fields: LogFields }[] = [];
    expect(
      await sender({ production: origin, development: origin }, keyPair().privateKey, { now: 0 }, logged).send(
        { token: TOKEN, environment: "production", sealed: false },
        "message",
      ),
    ).toBe("failed");
    expect(logged).toEqual([{ event: "push.sent", fields: expect.objectContaining({ service: "apns", status: 0, outcome: "failed" }) }]);
    expect(JSON.stringify(logged)).not.toContain(TOKEN);
  });
});

describe("an APNs alert in the phone's language", () => {
  it("names every kind's words by the English words themselves, which a build without the strings shows as they are", () => {
    for (const kind of Object.keys(ALERTS) as NotifyKind[]) {
      const payload = JSON.parse(apnsPayload(kind));
      expect(payload.aps.alert).toEqual({ body: ALERTS[kind], "loc-key": ALERTS[kind] });
      expect(apnsLocKey(kind)).toBe(ALERTS[kind]);
    }
  });

  it("keeps the key on a sealed notice's alert, which the phone shows when the notice can't be opened", () => {
    const payload = JSON.parse(apnsPayload("card", { id: "AQEBAQEBAQEBAQEBAQEBAQ", envelope: "c2VhbGVk" }));
    expect(payload.aps).toEqual({ alert: { body: "Your Sylo needs you", "loc-key": "Your Sylo needs you" }, sound: "default", "mutable-content": 1 });
  });

  it("sends the people kinds' fixed words under a collapse id of their own, so another person's item never hides your Sylo's message", async () => {
    const apns = await fakeApns();
    const send = sender({ production: apns.origin, development: apns.origin }, keyPair().privateKey, { now: 0 });
    for (const kind of ["people", "ask", "group"] as const) {
      await send.send({ token: TOKEN, environment: "production", sealed: true }, kind);
    }
    expect(apns.received.map((each) => each.headers["apns-collapse-id"])).toEqual(["sylo-people", "sylo-people", "sylo-people"]);
    expect(apns.received.map((each) => JSON.parse(each.body))).toEqual([
      { aps: { alert: { body: "Someone sent you something", "loc-key": "Someone sent you something" }, sound: "default" }, kind: "people" },
      { aps: { alert: { body: "Someone asked you something", "loc-key": "Someone asked you something" }, sound: "default" }, kind: "ask" },
      { aps: { alert: { body: "New in a group", "loc-key": "New in a group" }, sound: "default" }, kind: "group" },
    ]);
  });
});
