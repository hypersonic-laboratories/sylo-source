// Rules 148 to 153 against the real backend, with the fake core's heads, proofs, envelopes and cancel statements: what a vault-only web device's
// requests reach (an allow-list, at one step), its own scope wraps, and its retire. Each named guard is a test that fails when the line it names is
// reverted: the allow-list in `webDeviceRefusal`, the retired check before it, the proof-by-that-device check of `getScopeWraps`, the context and
// recipient checks of `putScopeWrap`, the deletion of wraps with a retire and with a stored head.
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, json, type RawRequest, type TestBackend } from "../test/backend.ts";
import { type FakeHead, fakeCancel, fakeEnvelope, fakeHead, fakeRecipient, fakeStatement, fakeTalkCard } from "../test/fake-core.ts";
import { appWrite, deviceId, postHead } from "../test/fake-requests.ts";
import { type Approver, approver, approverRead, approverWrite, b64, LAPTOP, PHONE, pairingBackend, WEB_DEVICE } from "../test/pairing.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const OTHER_WEB = deviceId(6);

/** A person whose phone and laptop are full devices and whose `WEB_DEVICE` is a web entry, and the web device's own session, tied to it. */
async function world(web: readonly string[] = [WEB_DEVICE], options: Parameters<typeof pairingBackend>[0] = {}) {
  const { backend } = await pairingBackend(options);
  backends.push(backend);
  const phone = await approver(backend, "dev-a", [PHONE, LAPTOP, ...web], web);
  const session = await devSignIn(backend, "dev-a");
  // The web device registers as itself, which ties its session to it (rule 24), as the pairing's session is tied to it from the approval (rule 136).
  const registered = await backend.send(appWrite(backend, session.token, WEB_DEVICE, json("PUT", `/v1/devices/${WEB_DEVICE}`, { platform: "web" })));
  expect(registered.status).toBe(200);
  return { backend, phone, web: session };
}

type World = Awaited<ReturnType<typeof world>>;

/** The web device asks with its background key's proof, on its own session. */
function asWeb(w: World, request: RawRequest, device = WEB_DEVICE) {
  return w.backend.send(appWrite(w.backend, w.web.token, device, request));
}

/** The web device asks with its session alone, on a route that takes no proof. */
function sessionOnly(w: World, request: RawRequest) {
  return w.backend.send({ ...request, headers: [...(request.headers ?? []), bearer(w.web.token)] });
}

/** A scope wrap for `device`'s `scope` and `epoch`, as a full device seals one: the context of crypto objects rule 256, the entry's recipient. */
function wrap(
  w: World,
  options: { device?: string; scope?: string; epoch?: number; recipient?: string; context?: Record<string, string | number | Uint8Array> } = {},
) {
  const { device = WEB_DEVICE, scope = "vault", epoch = 1 } = options;
  const recipient = fakeRecipient(options.recipient ?? device);
  const context = options.context ?? {
    use: "scope-wrap",
    account: w.phone.account,
    device: new Uint8Array(Buffer.from(device, "base64url")),
    scope,
    epoch,
  };
  return { envelope: b64(fakeEnvelope({ kid: recipient.kid, kem: recipient.kem, ctx: context })) };
}

function put(w: World, body: { envelope: string }, scope = "vault", epoch = 1, device = WEB_DEVICE) {
  return approverWrite(w.backend, w.phone, json("PUT", `/v1/scope-wraps/${device}/${scope}/${epoch}`, body));
}

function wrapsOf(w: World, device = WEB_DEVICE) {
  return w.backend.send(appWrite(w.backend, w.web.token, device, { method: "GET", target: `/v1/scope-wraps/${device}` }));
}

const WRONG_DEVICE = { error: "proof_refused", detail: "wrong_device" };

describe("what a web device's requests reach (rule 148)", () => {
  it("web_proof_on_bundle_head_is_wrong_device: the routes that change the account's keys are a full device's", async () => {
    const w = await world();
    const next = fakeHead({ seq: 1, devices: [PHONE, LAPTOP, WEB_DEVICE], web: [WEB_DEVICE], webUntil: [w.backend.clock.now + 60_000], salt: "next" });
    const head = b64(next);
    // `post_bundle_head` takes no proof: the web device asks with the session its device came with, and is refused before any head is read.
    expect((await sessionOnly(w, json("POST", "/v1/bundle", { head }))).json).toEqual(WRONG_DEVICE);
    // And a proof by either key of it on the routes that take one.
    const refused = [
      json("PUT", "/v1/ark-wrap", { wrap: b64(new Uint8Array(40)) }),
      json("POST", `/v1/pairings/${b64(new Uint8Array(16))}/approval`, { transfer: b64(new Uint8Array(40)), device: b64(new Uint8Array(16)) }),
      { method: "DELETE", target: `/v1/devices/${LAPTOP}` },
      { method: "PUT", target: `/v1/devices/${LAPTOP}/push`, body: JSON.stringify({ service: "fcm", token: "t" }) },
    ];
    for (const request of refused) {
      expect((await asWeb(w, request)).json, request.target).toEqual(WRONG_DEVICE);
    }
    // The phone's own head goes through: the boundary is the web device's, not the route's.
    expect((await postHead(w.backend, w.phone.user.token, next)).status).toBe(200);
  });

  it("web_proof_on_core_records_is_wrong_device, web_proof_on_vault_records_accepted: of the scopes it reads, only the vault's", async () => {
    const w = await world();
    for (const target of ["/v1/records/core/note", "/v1/records/core/note/abc", "/v1/records/files/doc", "/v1/records/routine:AAAAAAAAAAAAAAAAAAAAAA/x"]) {
      expect((await sessionOnly(w, { method: "GET", target })).json, target).toEqual(WRONG_DEVICE);
    }
    expect((await sessionOnly(w, { method: "GET", target: "/v1/records/vault/login" })).status).toBe(200);
    expect((await sessionOnly(w, { method: "GET", target: "/v1/records/vault/login/abc" })).json).toEqual({ error: "record_not_found" });
    // The chain is public data the device reads to know what it may open.
    expect((await sessionOnly(w, { method: "GET", target: "/v1/bundle" })).status).toBe(200);
    // A full device reads every scope, as it did.
    expect((await w.backend.send({ method: "GET", target: "/v1/records/core/note", headers: [bearer(w.phone.user.token)] })).status).toBe(200);
  });

  it("is a list of what is allowed: every route not named is out of its reach", async () => {
    const w = await world();
    for (const target of ["/v1/devices", "/v1/epochs", "/v1/unlock-log", "/v1/ark-wrap", "/v1/usage", "/v1/changes", "/v1/join-notice"]) {
      expect((await sessionOnly(w, { method: "GET", target })).json, target).toEqual(WRONG_DEVICE);
    }
    // Not even through the route it retires itself by: that is the edge's (rule 150).
    const retire = json("POST", "/v1/cancels", { cancel: b64(fakeCancel("device", WEB_DEVICE)) });
    expect((await sessionOnly(w, retire)).json).toEqual(WRONG_DEVICE);
  });

  it("registers itself as the platform web, and no other device", async () => {
    const w = await world();
    const target = `/v1/devices/${WEB_DEVICE}`;
    expect((await asWeb(w, json("PUT", target, { platform: "android" }))).json).toEqual(WRONG_DEVICE);
    expect((await asWeb(w, json("PUT", `/v1/devices/${LAPTOP}`, { platform: "web" }))).json).toEqual(WRONG_DEVICE);
    expect((await asWeb(w, json("PUT", target, { platform: "web" }))).status).toBe(200);
    // With its core version (rule 24, from 1.51) and without it, as a web build that predates it registers.
    expect((await asWeb(w, json("PUT", target, { platform: "web", core: 1 }))).json).toMatchObject({ device: WEB_DEVICE, platform: "web", core: 1 });
    expect((await asWeb(w, json("PUT", target, { platform: "android", core: 1 }))).json).toEqual(WRONG_DEVICE);
    expect((await asWeb(w, json("PUT", target, { platform: "web" }))).json).not.toHaveProperty("core");
    // A full device keeps registering as the platform of its own; and as a web entry's, the platform of a web entry is `web` whoever signs (rule 148).
    expect((await approverWrite(w.backend, w.phone, json("PUT", target, { platform: "android" }), { device: WEB_DEVICE })).json).toEqual(WRONG_DEVICE);
    expect((await approverWrite(w.backend, w.phone, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" }))).status).toBe(200);
  });

  it("reaches nothing as a full device does: a device the head lists as a full device is not held to the table", async () => {
    const w = await world();
    expect((await w.backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(w.phone.user.token)] })).status).toBe(200);
  });
});

/** Gives the approver's account a line and its talk card number `n`, each by the phone's proof, as a full device puts them (rules 209 and 236). */
async function withTalkCard(w: World, who: Approver, n: number, device = PHONE): Promise<Uint8Array> {
  const account = b64(who.account);
  if (n === 1) {
    const statement = fakeStatement({ account, n: 0, step: "first", seq: 0, at: w.backend.clock.now });
    const line = await approverWrite(w.backend, who, json("PUT", "/v1/people/line", { statement: b64(statement) }), { device });
    expect(line.status).toBe(200);
  }
  const card = fakeTalkCard({ account, n });
  const stored = await approverWrite(w.backend, who, json("PUT", "/v1/people/talk-card", { card: b64(card) }), { device });
  expect([stored.status, stored.json?.error]).toEqual([200, undefined]);
  return card;
}

describe("its own account's talk card (rules 148 and 237)", () => {
  it("web_device_reads_own_talk_card: a web device reads its own account's record and newest talk card, never another account's", async () => {
    const w = await world();
    await withTalkCard(w, w.phone, 1);
    const newest = await withTalkCard(w, w.phone, 2);
    const own = await sessionOnly(w, { method: "GET", target: `/v1/people/${b64(w.phone.account)}?n=4294967295` });
    expect([own.status, own.json?.account, own.json?.talk]).toEqual([200, b64(w.phone.account), b64(newest)]);
    // Another person, related to this one by a contact row, so that a full device of this account is served their record and card.
    const otherPhone = deviceId(7);
    const other = await approver(w.backend, "dev-b", [otherPhone]);
    const theirs = await withTalkCard(w, other, 1, otherPhone);
    await w.backend.pool.query("INSERT INTO api.contacts (user_id, contact, made) VALUES ($1, $2, 0)", [w.phone.user.user, other.account]);
    const target = `/v1/people/${b64(other.account)}`;
    const byPhone = await approverRead(w.backend, w.phone, target);
    expect([byPhone.status, byPhone.json?.talk]).toEqual([200, b64(theirs)]);
    // The web device is refused at rule 148's step, before the route's own checks: not even `person_unknown` says whether the two are related.
    expect((await sessionOnly(w, { method: "GET", target })).json).toEqual(WRONG_DEVICE);
    expect((await sessionOnly(w, { method: "GET", target: `/v1/people/${b64(new Uint8Array(32).fill(9))}` })).json).toEqual(WRONG_DEVICE);
  });

  it("web_own_reads_counted_apart: a web device's reads of its own record have their own hourly count, and never spend the account's", async () => {
    const w = await world([WEB_DEVICE], { personReadsPerHour: 2, personWebReadsPerHour: 3 });
    await withTalkCard(w, w.phone, 1);
    const target = `/v1/people/${b64(w.phone.account)}`;
    const byWeb = () => sessionOnly(w, { method: "GET", target });
    const byPhone = () => approverRead(w.backend, w.phone, target);
    for (let each = 0; each < 3; each += 1) {
      expect((await byWeb()).status).toBe(200);
    }
    const limited = await byWeb();
    expect([limited.status, limited.json?.error]).toEqual([429, "rate_limited"]);
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    // The account's 2 are untouched by the browser's 4: the phone reads twice, and only its third is refused.
    expect((await byPhone()).status).toBe(200);
    expect((await byPhone()).status).toBe(200);
    expect((await byPhone()).status).toBe(429);
  });

  it("reaches no other person route: the card, the line, the talk card and the contacts stay a full device's", async () => {
    const w = await world();
    await withTalkCard(w, w.phone, 1);
    const refused = [
      json("PUT", "/v1/people/talk-card", { card: b64(fakeTalkCard({ account: b64(w.phone.account), n: 2 })) }),
      json("PUT", "/v1/people/line", { statement: b64(new Uint8Array(64)) }),
      json("PUT", "/v1/people/card", { card: b64(new Uint8Array(64)) }),
      { method: "DELETE", target: `/v1/contacts/${b64(new Uint8Array(32).fill(9))}` },
      { method: "DELETE", target: `/v1/talk-wraps/${WEB_DEVICE}` },
      json("PUT", `/v1/talk-wraps/${WEB_DEVICE}/0/1`, { envelope: b64(new Uint8Array(64)) }),
    ];
    for (const request of refused) {
      expect((await asWeb(w, request)).json, `${request.method} ${request.target}`).toEqual(WRONG_DEVICE);
    }
  });
});

describe("scope wraps (rule 149)", () => {
  it("put_scope_wrap_by_web_entry_refused: a web entry's proof is refused where it is checked, a full device's accepted", async () => {
    const w = await world();
    const target = `/v1/scope-wraps/${WEB_DEVICE}/vault/1`;
    expect((await asWeb(w, json("PUT", target, wrap(w)))).json).toEqual(WRONG_DEVICE);
    expect((await put(w, wrap(w))).json).toEqual({});
    expect((await wrapsOf(w)).json).toEqual({ wraps: [{ scope: "vault", epoch: 1, envelope: wrap(w).envelope }] });
  });

  it("get_scope_wraps_only_by_that_device: another device's proof reads none", async () => {
    const w = await world([WEB_DEVICE, OTHER_WEB]);
    expect((await put(w, wrap(w))).json).toEqual({});
    expect((await put(w, wrap(w, { device: OTHER_WEB }), "vault", 1, OTHER_WEB)).json).toEqual({});
    const read = (device: string, as: string) =>
      w.backend.send(appWrite(w.backend, w.phone.user.token, as, { method: "GET", target: `/v1/scope-wraps/${device}` }));
    // A full device asks for a web device's wraps: its own proof is not that device's.
    expect((await read(WEB_DEVICE, PHONE)).json).toEqual({ error: "wrong_device" });
    // The other web device asks for this one's: refused where its proof is checked, with the web allow-list's code.
    expect((await asWeb(w, { method: "GET", target: `/v1/scope-wraps/${OTHER_WEB}` })).json).toEqual(WRONG_DEVICE);
    // Each reads its own.
    expect((await wrapsOf(w)).json).toEqual({ wraps: [{ scope: "vault", epoch: 1, envelope: wrap(w).envelope }] });
  });

  it("put_scope_wrap_wrong_context_refused: the wrap is the one its place says, in the order of rule 149", async () => {
    const w = await world();
    const device = new Uint8Array(Buffer.from(WEB_DEVICE, "base64url"));
    const context = { use: "scope-wrap", account: w.phone.account, device, scope: "vault", epoch: 1 };
    // Not a web entry of the newest head (a phone), then not one of the six scopes, then an epoch the head doesn't list.
    expect((await put(w, wrap(w, { device: PHONE }), "vault", 1, PHONE)).json).toEqual({ error: "unknown_device" });
    expect((await put(w, wrap(w), "workspace", 1)).json).toEqual({ error: "invalid_request" });
    expect((await put(w, wrap(w), "vault", 2)).json).toEqual({ error: "invalid_request" });
    // A header that doesn't decode.
    const bad = b64(fakeEnvelope({ kid: new Uint8Array(32), kem: 32, ctx: context, undecodable: "invalid_object" }));
    expect((await put(w, { envelope: bad })).json).toEqual({ error: "invalid_envelope", detail: "invalid_object" });
    // A context that isn't exactly rule 256's: another scope, epoch, device or account, an extra member.
    for (const other of [
      { ...context, scope: "core" },
      { ...context, epoch: 2 },
      { ...context, device: new Uint8Array(16).fill(1) },
      { ...context, account: new Uint8Array(32).fill(1) },
      { ...context, use: "record" },
      { ...context, extra: "x" },
    ]) {
      expect((await put(w, wrap(w, { context: other }))).json, JSON.stringify(Object.keys(other))).toEqual({ error: "wrong_context" });
    }
    // The recipient key: not the entry's (another entry's key, or its KEM wrong).
    expect((await put(w, wrap(w, { recipient: OTHER_WEB }))).json).toEqual({ error: "wrong_recipient" });
    expect((await put(w, { envelope: b64(fakeEnvelope({ kid: fakeRecipient(WEB_DEVICE).kid, kem: 33, ctx: context })) })).json).toEqual({
      error: "wrong_recipient",
    });
    // Nothing was stored, and the right one is, replacing itself.
    expect((await wrapsOf(w)).json).toEqual({ wraps: [] });
    expect((await put(w, wrap(w))).json).toEqual({});
    expect((await put(w, wrap(w))).json).toEqual({});
    expect((await wrapsOf(w)).json).toEqual({ wraps: [{ scope: "vault", epoch: 1, envelope: wrap(w).envelope }] });
  });

  it("answers the wraps of the epochs the newest head lists, in scope order", async () => {
    const w = await world();
    for (const scope of ["vault", "core", "files"]) {
      expect((await put(w, wrap(w, { scope }), scope, 1)).json).toEqual({});
    }
    const answer = await wrapsOf(w);
    expect((answer.json as { wraps: { scope: string }[] }).wraps.map((entry) => entry.scope)).toEqual(["core", "files", "vault"]);
  });
});

describe("retiring a web device (rule 150)", () => {
  it("retire_recorded_and_wraps_deleted: recorded for good, with its wraps, registration and sessions gone", async () => {
    const w = await world();
    expect((await put(w, wrap(w))).json).toEqual({});
    const retire = json("POST", "/v1/cancels", { cancel: b64(fakeCancel("device", WEB_DEVICE)) });
    const answer = await w.backend.send({ ...retire, headers: [bearer(w.phone.user.token)] });
    expect(answer.json).toEqual({ device: WEB_DEVICE, recorded: true });
    const rows = (sql: string) => w.backend.pool.query(sql).then((result) => result.rows);
    expect(await rows("SELECT count(*)::int AS n FROM api.scope_wraps")).toEqual([{ n: 0 }]);
    expect(await rows("SELECT count(*)::int AS n FROM api.retired_devices")).toEqual([{ n: 1 }]);
    expect(await rows("SELECT count(*)::int AS n FROM api.devices WHERE platform = 'web'")).toEqual([{ n: 0 }]);
    // Its session ended with it.
    expect((await sessionOnly(w, { method: "GET", target: "/v1/bundle" })).status).toBe(401);
    // Once more changes nothing, and a statement for a device that isn't a web entry is the core's to refuse.
    expect((await w.backend.send({ ...retire, headers: [bearer(w.phone.user.token)] })).json).toEqual({ device: WEB_DEVICE, recorded: true });
    const other = json("POST", "/v1/cancels", { cancel: b64(fakeCancel("device", PHONE)) });
    expect((await w.backend.send({ ...other, headers: [bearer(w.phone.user.token)] })).json).toEqual({ error: "cancel_refused", detail: "wrong_device" });
  });

  it("retired_device_proof_refused: its proofs are refused as an unknown key's, before the allow-list, while the chain still lists it", async () => {
    const w = await world();
    const fresh = await devSignIn(w.backend, "dev-a");
    const retire = json("POST", "/v1/cancels", { cancel: b64(fakeCancel("device", WEB_DEVICE)) });
    expect((await w.backend.send({ ...retire, headers: [bearer(w.phone.user.token)] })).status).toBe(200);
    // The chain knows nothing of retires: the core still takes its proof, and the backend's own record refuses it, on a route the table allows and one it doesn't.
    for (const request of [{ method: "GET", target: `/v1/scope-wraps/${WEB_DEVICE}` }, json("PUT", "/v1/ark-wrap", { wrap: b64(new Uint8Array(40)) })]) {
      const answer = await w.backend.send(appWrite(w.backend, fresh.token, WEB_DEVICE, request));
      expect(answer.json, request.target).toEqual({ error: "proof_refused", detail: "unknown_key" });
    }
    // And the wrap it can no more be given.
    expect((await put(w, wrap(w))).json).toEqual({ error: "unknown_device" });
  });
});

describe("heads that drop what a wrap is for (rule 149)", () => {
  async function stored(w: World, head: Partial<FakeHead> & { seq: number }) {
    const answer = await postHead(w.backend, w.phone.user.token, {
      devices: [PHONE, LAPTOP, WEB_DEVICE],
      web: [WEB_DEVICE],
      webUntil: [w.backend.clock.now + 60_000],
      salt: `head-${head.seq}`,
      ...head,
    });
    expect(answer.status, JSON.stringify(answer.json)).toBe(200);
  }

  const count = (w: World) =>
    w.backend.pool.query("SELECT scope, epoch::int AS epoch FROM api.scope_wraps ORDER BY scope, epoch").then((result) => result.rows);

  it("head_dropping_entry_deletes_wraps: a head that no longer lists the web entry deletes its wraps and ends its session", async () => {
    const w = await world();
    expect((await put(w, wrap(w))).json).toEqual({});
    await stored(w, { seq: 1, devices: [PHONE, LAPTOP], web: [], webUntil: [] });
    expect(await count(w)).toEqual([]);
    expect((await sessionOnly(w, { method: "GET", target: "/v1/bundle" })).status).toBe(401);
  });

  it("deletes the wraps of an epoch a head no longer lists, and keeps the others", async () => {
    const w = await world();
    await stored(w, {
      seq: 1,
      epochs: [
        { scope: "core", epoch: 1 },
        { scope: "vault", epoch: 1 },
        { scope: "vault", epoch: 2 },
      ],
    });
    expect((await put(w, wrap(w, { scope: "vault", epoch: 1 }), "vault", 1)).json).toEqual({});
    expect((await put(w, wrap(w, { scope: "vault", epoch: 2 }), "vault", 2)).json).toEqual({});
    expect((await put(w, wrap(w, { scope: "core" }), "core", 1)).json).toEqual({});
    await stored(w, {
      seq: 2,
      epochs: [
        { scope: "core", epoch: 1 },
        { scope: "vault", epoch: 2 },
      ],
    });
    expect(await count(w)).toEqual([
      { scope: "core", epoch: 1 },
      { scope: "vault", epoch: 2 },
    ]);
    expect(((await wrapsOf(w)).json as { wraps: { scope: string; epoch: number }[] }).wraps.map((entry) => `${entry.scope}${entry.epoch}`)).toEqual([
      "core1",
      "vault2",
    ]);
  });
});

describe("the account's purge", () => {
  it("takes the wraps and the retires with the rest", async () => {
    const { USER_TABLES } = await import("./deletion.ts");
    expect(USER_TABLES).toContain("scope_wraps");
    expect(USER_TABLES).toContain("retired_devices");
  });
});

// Who it is for: used only to keep the helper above typed.
export type { Approver };
