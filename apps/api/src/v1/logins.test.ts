// Rules 134, 136, 138 and 140 against the real backend, with the fake core's heads, proofs, intents and cancel statements: a browser logs in
// through the person's phone, gets a companion session that only the report route takes, shows in the device list, and its login ends on each
// of its four ends.
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, json, type TestBackend } from "../test/backend.ts";
import { fakeCancel, fakeHead, fakeIntent } from "../test/fake-core.ts";
import { postHead } from "../test/fake-requests.ts";
import {
  type Approver,
  approver,
  approverRead,
  approverWrite,
  b64,
  bytesOf,
  type JoinerPairing,
  LAPTOP,
  offeredByJoiner,
  PHONE,
  PHONE_TOKEN,
  pairingBackend,
  poll,
} from "../test/pairing.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const HOUR = 3_600_000;
const TWELVE_HOURS = 12 * HOUR;
const BUILD = { platform: "web", version: "1.0.0" };

async function started() {
  const made = await pairingBackend();
  backends.push(made.backend);
  return made;
}

/** A grant: a web intent a device of the person's signed (`by`, the phone unless given), in the fake core's form. */
function grantOf(
  backend: TestBackend,
  name: string,
  options: { readonly kind?: string; readonly refuse?: string; readonly by?: string; readonly lasts?: number } = {},
) {
  const id = b64(bytesOf(`grant ${name}`, 32));
  const scopes = ["core", "conversation", "connectors", "files"].map((scope) => ({ scope, epoch: 1 }));
  const intent = fakeIntent({
    kind: options.kind ?? "web",
    id,
    nbf: backend.clock.now,
    exp: backend.clock.now + (options.lasts ?? TWELVE_HOURS),
    scopes,
    reads: 1_000_000,
    by: options.by ?? PHONE,
    ...(options.refuse === undefined ? {} : { refuse: options.refuse }),
  });
  return { id, intent: b64(intent) };
}

/** The grant's deposit, put directly: the fake core reads no envelope (`put_deposit` of a real one is the real core's test). */
async function deposit(backend: TestBackend, who: Approver, grant: { readonly id: string }) {
  const id = Buffer.from(grant.id, "base64url");
  await backend.pool.query("INSERT INTO api.deposits (user_id, intent, root, deposit, exp, at) VALUES ($1, $2, $2, $3, $4, $5)", [
    who.user.user,
    id,
    bytesOf("deposit", 64),
    backend.clock.now + TWELVE_HOURS,
    backend.clock.now,
  ]);
}

interface LoggedIn {
  readonly pairing: JoinerPairing;
  readonly grant: { readonly id: string; readonly intent: string };
  readonly session: { readonly session: string; readonly backendToken: string; readonly edgeToken: string; readonly expires: number };
}

/**
 * A browser logs in through `device`, which signs the grant: its pairing offered, the grant deposited and approved (by the phone's proof unless
 * `proof` says), and the claim's companion session.
 */
async function logIn(backend: TestBackend, who: Approver, name: string, device = PHONE, proof = device): Promise<LoggedIn> {
  const pairing = await offeredByJoiner(backend, who, "browser", name);
  const grant = grantOf(backend, name, { by: device });
  await deposit(backend, who, grant);
  const approval = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf(`${name} transfer`, 200)), grant: grant.intent });
  const approved = await approverWrite(backend, who, approval, { device: proof, presence: true });
  if (approved.status !== 200) {
    throw new Error(`approving answered ${approved.status} ${JSON.stringify(approved.json)}`);
  }
  const claimed = await poll(backend, pairing);
  return { pairing, grant, session: claimed.json?.session as LoggedIn["session"] };
}

function report(backend: TestBackend, token: string) {
  return backend.send(json("POST", "/v1/feedback", { kind: "issue", text: "The page went blank", build: BUILD }, [bearer(token)]));
}

describe("a browser logs in", () => {
  it("answers the join notice the browser made as it showed its code, so no device offers to approve a login that is already in, and the ask still counts", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await offeredByJoiner(backend, phone, "browser", "chrome");
    await backend.pool.query("INSERT INTO api.join_notices (user_id, session, at) VALUES ($1, $2, $3)", [
      phone.user.user,
      Buffer.alloc(16, 4),
      backend.clock.now,
    ]);
    const seen = async () => ((await approverRead(backend, phone, "/v1/join-notice")).json as { at?: number }).at;
    expect(await seen()).toBe(backend.clock.now);
    const grant = grantOf(backend, "chrome", { by: PHONE });
    await deposit(backend, phone, grant);
    const approval = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("chrome transfer", 200)), grant: grant.intent });
    expect((await approverWrite(backend, phone, approval, { device: PHONE, presence: true })).status).toBe(200);
    expect(await seen()).toBeUndefined();
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.join_notices")).rows[0]?.n).toBe(1);
  });

  it("gets a companion session naming its grant, and every device gets the login's notice", async () => {
    const { backend, fcm } = await started();
    const phone = await approver(backend);
    const { grant, session } = await logIn(backend, phone, "chrome");
    expect(fcm.sent).toEqual([{ target: { token: PHONE_TOKEN, environment: undefined, sealed: false }, kind: "login", notice: undefined }]);
    const edge = parseSessionToken(session.edgeToken);
    const backendToken = parseSessionToken(session.backendToken);
    expect(edge.ok && edge.claims).toMatchObject({ aud: "edge", grant: grant.id, sub: phone.user.user });
    expect(backendToken.ok && backendToken.claims).toMatchObject({ aud: "backend", grant: grant.id });
    // The grant is registered as post_intent registers one.
    const { rows } = await backend.pool.query("SELECT kind FROM api.intents WHERE id = $1", [Buffer.from(grant.id, "base64url")]);
    expect(rows).toEqual([{ kind: "web" }]);
  });

  it("takes the companion session's backend token at the report route alone", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const { session } = await logIn(backend, phone, "chrome");
    expect((await report(backend, session.backendToken)).status).toBe(200);
    for (const target of ["/v1/devices", "/v1/bundle", "/v1/ark-wrap", "/v1/unlock-log"]) {
      const answer = await backend.send({ method: "GET", target, headers: [bearer(session.backendToken)] });
      expect([target, answer.status, answer.json]).toEqual([target, 403, { error: "caller_not_allowed" }]);
    }
    expect((await backend.send({ method: "GET", target: "/auth/phone", headers: [bearer(session.backendToken)] })).json).toEqual({ error: "unauthenticated" });
  });

  it("ends the companion session when its grant does, at the latest, and renews it until then", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const { session } = await logIn(backend, phone, "chrome");
    backend.clock.now += 2 * HOUR;
    const renewed = await backend.send(json("POST", "/auth/token", { session: session.session }));
    expect(renewed.status).toBe(200);
    const hour = backend.clock.now - (backend.clock.now % HOUR);
    const listed = (await approverRead(backend, { user: { token: await phoneToken(backend, phone) } }, "/v1/devices")).json;
    expect((listed?.logins as unknown[] | undefined)?.[0]).toMatchObject({
      seen: hour,
    });
    backend.clock.now += TWELVE_HOURS;
    expect((await backend.send(json("POST", "/auth/token", { session: session.session }))).json).toEqual({ error: "unauthenticated" });
  });

  it("refuses a grant that isn't a web intent, one that doesn't verify, and one with no deposit", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await offeredByJoiner(backend, phone, "browser");
    const approve = (grant: string) =>
      approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), grant }), { presence: true });
    expect((await approve(grantOf(backend, "routine", { kind: "routine" }).intent)).json).toEqual({ error: "intent_refused", detail: "wrong_audience" });
    expect((await approve(grantOf(backend, "bad", { refuse: "bad_signature" }).intent)).json).toEqual({ error: "intent_refused", detail: "bad_signature" });
    expect((await approve(grantOf(backend, "chrome").intent)).json).toEqual({ error: "deposit_not_found" });
    expect((await approverRead(backend, phone, `/v1/pairings/${pairing.id}`)).json).toMatchObject({ state: "offered" });
  });
});

/** A fresh backend token of the phone's own session, as its app renews it. */
async function phoneToken(backend: TestBackend, who: Approver): Promise<string> {
  return String((await backend.send(json("POST", "/auth/token", { session: who.user.session }))).json?.backendToken);
}

function logins(backend: TestBackend, who: Approver, token: string) {
  return approverRead(backend, { ...who, user: { ...who.user, token } }, "/v1/devices").then((answer) => answer.json?.logins);
}

describe("the device list's web logins, and their ends", () => {
  it("lists a login with the device that approved it, and ends it with a cancel naming its grant", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const at = backend.clock.now;
    const { grant, session } = await logIn(backend, phone, "chrome");
    const hour = at - (at % HOUR);
    expect(await logins(backend, phone, phone.user.token)).toEqual([{ grant: grant.id, by: PHONE, at, exp: at + TWELVE_HOURS, seen: hour }]);

    const cancel = await backend.send(json("POST", "/v1/cancels", { cancel: b64(fakeCancel("intent", grant.id)) }, [bearer(phone.user.token)]));
    expect(cancel.json).toEqual({ intent: grant.id, recorded: true });
    expect(await logins(backend, phone, phone.user.token)).toEqual([
      { grant: grant.id, by: PHONE, at, exp: at + TWELVE_HOURS, seen: hour, ended: at, end: "cancelled" },
    ]);
    expect((await report(backend, session.backendToken)).json).toEqual({ error: "unauthenticated" });
    const { rowCount } = await backend.pool.query("SELECT 1 FROM api.deposits");
    expect(rowCount).toBe(0);
  });

  it("ends the logins of the grants a removed device signed, whichever device's proof approved them", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const signedByLaptop = await logIn(backend, phone, "edge", LAPTOP, PHONE);
    expect(((await logins(backend, phone, phone.user.token)) as { by: string }[])[0]?.by).toBe(LAPTOP);
    expect((await postHead(backend, phone.user.token, fakeHead({ seq: 1, devices: [PHONE] }))).status).toBe(200);
    expect(((await logins(backend, phone, phone.user.token)) as { end?: string }[])[0]?.end).toBe("removed");
    expect((await report(backend, signedByLaptop.session.backendToken)).json).toEqual({ error: "unauthenticated" });
  });

  it("ends the logins a removed device approved, and their sessions, and no other", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const byPhone = await logIn(backend, phone, "chrome");
    const byLaptop = await logIn(backend, phone, "firefox", LAPTOP);
    expect((await postHead(backend, phone.user.token, fakeHead({ seq: 1, devices: [PHONE] }))).status).toBe(200);
    const listed = (await logins(backend, phone, phone.user.token)) as { grant: string; end?: string }[];
    expect(new Map(listed.map(({ grant, end }) => [grant, end]))).toEqual(
      new Map([
        [byPhone.grant.id, undefined],
        [byLaptop.grant.id, "removed"],
      ]),
    );
    expect((await report(backend, byLaptop.session.backendToken)).json).toEqual({ error: "unauthenticated" });
    expect((await report(backend, byPhone.session.backendToken)).status).toBe(200);
  });

  it("ends a lasting hands login with the device that signed it, and keeps the one another device signed", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const lasting = 3650 * 24 * HOUR;
    const login = async (name: string, by: string) => {
      const pairing = await offeredByJoiner(backend, phone, "browser", name);
      const grant = grantOf(backend, name, { kind: "hands", by, lasts: lasting });
      const approval = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf(`${name} transfer`, 200)), grant: grant.intent });
      expect((await approverWrite(backend, phone, approval, { device: PHONE, presence: true })).status).toBe(200);
      const claimed = await poll(backend, pairing);
      return { grant, session: claimed.json?.session as LoggedIn["session"] };
    };
    const byPhone = await login("hands-phone", PHONE);
    const byLaptop = await login("hands-laptop", LAPTOP);
    expect((await report(backend, byLaptop.session.backendToken)).status).toBe(200);
    expect((await postHead(backend, phone.user.token, fakeHead({ seq: 1, devices: [PHONE] }))).status).toBe(200);
    const listed = (await logins(backend, phone, phone.user.token)) as { grant: string; end?: string }[];
    expect(new Map(listed.map(({ grant, end }) => [grant, end]))).toEqual(
      new Map([
        [byPhone.grant.id, undefined],
        [byLaptop.grant.id, "removed"],
      ]),
    );
    expect((await report(backend, byLaptop.session.backendToken)).json).toEqual({ error: "unauthenticated" });
    expect((await report(backend, byPhone.session.backendToken)).status).toBe(200);
  });

  it("ends a login when its browser signs out, and shows one whose grant ran out as expired, for 30 days", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const at = backend.clock.now;
    const chrome = await logIn(backend, phone, "chrome");
    const safari = await logIn(backend, phone, "safari");
    expect((await backend.send(json("POST", "/auth/sign-out", { session: chrome.session.session }))).json).toEqual({});
    backend.clock.now += TWELVE_HOURS;
    const listed = (await logins(backend, phone, await phoneToken(backend, phone))) as { grant: string; ended?: number; end?: string }[];
    expect(new Map(listed.map(({ grant, ended, end }) => [grant, { ended, end }]))).toEqual(
      new Map([
        [chrome.grant.id, { ended: at, end: "signed-out" }],
        [safari.grant.id, { ended: at + TWELVE_HOURS, end: "expired" }],
      ]),
    );
    // The phone's own session stays live by its renewals while the 30 days pass.
    backend.clock.now += 20 * 24 * HOUR;
    expect(await logins(backend, phone, await phoneToken(backend, phone))).toHaveLength(2);
    backend.clock.now += 20 * 24 * HOUR;
    expect(await logins(backend, phone, await phoneToken(backend, phone))).toEqual([]);
  });

  it("lists a login as ended when its session was revoked or ran out without a sign-out of its own, and keeps one whose session is live", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const retired = await logIn(backend, phone, "retired");
    const idle = await logIn(backend, phone, "idle");
    const live = await logIn(backend, phone, "live");
    const at = backend.clock.now;
    // a web device's retire revokes the sessions it held without going through the sign-out that marks the login
    await backend.pool.query("UPDATE api.sessions SET revoked = $2 WHERE grant_id = $1", [Buffer.from(retired.grant.id, "base64url"), at + HOUR]);
    await backend.pool.query("UPDATE api.sessions SET expires = $2 WHERE grant_id = $1", [Buffer.from(idle.grant.id, "base64url"), at + 2 * HOUR]);
    backend.clock.now += 3 * HOUR;
    const listed = (await logins(backend, phone, await phoneToken(backend, phone))) as { grant: string; ended?: number; end?: string }[];
    expect(new Map(listed.map(({ grant, ended, end }) => [grant, { ended, end }]))).toEqual(
      new Map([
        [retired.grant.id, { ended: at + HOUR, end: "signed-out" }],
        [idle.grant.id, { ended: at + 2 * HOUR, end: "expired" }],
        [live.grant.id, { ended: undefined, end: undefined }],
      ]),
    );
  });

  it("ends a web session after 7 days unused, keeps one used 6 days ago, and leaves a phone's session idle for 8 days alone", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const old = await logIn(backend, phone, "old");
    const recent = await logIn(backend, phone, "recent");
    const now = backend.clock.now;
    // the old browser has been idle 8 days, the recent one 6; the phone has not been used for 8 days either
    const idleSince = (grant: string, days: number) =>
      backend.pool.query("UPDATE api.sessions SET created = $2, used = $2 WHERE grant_id = $1", [Buffer.from(grant, "base64url"), now - days * 24 * HOUR]);
    await idleSince(old.grant.id, 8);
    await idleSince(recent.grant.id, 6);
    await backend.pool.query("UPDATE api.sessions SET created = least(created, $2), used = $2 WHERE grant_id IS NULL AND user_id = $1", [
      phone.user.user,
      now - 8 * 24 * HOUR,
    ]);
    const listed = (await logins(backend, phone, await phoneToken(backend, phone))) as { grant: string; ended?: number; end?: string }[];
    expect(new Map(listed.map(({ grant, ended, end }) => [grant, { ended: ended !== undefined, end }]))).toEqual(
      new Map([
        [old.grant.id, { ended: true, end: "expired" }],
        [recent.grant.id, { ended: false, end: undefined }],
      ]),
    );
    const renewed = await backend.send(json("POST", "/auth/token", { session: recent.session.session }));
    expect(renewed.status).toBe(200);
    const refused = await backend.send(json("POST", "/auth/token", { session: old.session.session }));
    expect(refused.status).not.toBe(200);
  });
});
