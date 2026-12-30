// Rule 148's session side, against the real backend with the fake core: a web device's session, from the approval that says `web` to the head that lists it.
// It ends 30 days after the approval and no later than the entry's `until`, which a head moves; it is held to the web device's allow-list from the claim,
// before any stored head lists the device, and by its own device's proofs alone; its tokens say `vault`; and an approval's `web` is its head's word.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, json, type TestBackend } from "../test/backend.ts";
import { fakeHead, fakeStatement, fakeTalkCard } from "../test/fake-core.ts";
import { appWrite, deviceId, postHead } from "../test/fake-requests.ts";
import { type Approver, approver, approverWrite, b64, bytesOf, LAPTOP, offeredByJoiner, PHONE, pairingBackend, poll, WEB_DEVICE } from "../test/pairing.ts";

const DAY_MS = 24 * 3_600_000;

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const WRONG_DEVICE = { error: "proof_refused", detail: "wrong_device" };

/** The head that adds the web entry, valid for `span` milliseconds from the backend's clock. */
function addingHead(backend: TestBackend, span: number, more: { seq?: number; salt?: string } = {}) {
  return fakeHead({
    seq: more.seq ?? 1,
    devices: [PHONE, LAPTOP, WEB_DEVICE],
    web: [WEB_DEVICE],
    webUntil: [backend.clock.now + span],
    salt: more.salt ?? "dev-a",
  });
}

async function started(devices: readonly string[] = [PHONE, LAPTOP], web: readonly string[] = []) {
  const { backend } = await pairingBackend();
  backends.push(backend);
  const phone = await approver(backend, "dev-a", devices, web);
  return { backend, phone };
}

interface Joined {
  readonly id: string;
  readonly ticket: string;
  readonly approvedAt: number;
}

/** A joiner's device pairing, approved by the phone with `body`'s members beside the transfer and the device. */
async function approved(backend: TestBackend, phone: Approver, body: Record<string, unknown>, name = "joiner") {
  const pairing = await offeredByJoiner(backend, phone, "device", name);
  const approval = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: WEB_DEVICE, ...body });
  return { pairing, approvedAt: backend.clock.now, answer: (await approverWrite(backend, phone, approval, { presence: true })).json };
}

/** The joiner's claim: its session as the poll answers it. */
async function claim(backend: TestBackend, pairing: Pick<Joined, "id" | "ticket">) {
  const answer = (await poll(backend, pairing)).json as { session?: { session: string; backendToken: string; edgeToken: string; expires: number } };
  if (answer.session === undefined) {
    throw new Error(`the claim gave no session: ${JSON.stringify(answer)}`);
  }
  return answer.session;
}

const webRow = (backend: TestBackend) =>
  backend.pool
    .query("SELECT web, ends, expires, created FROM api.sessions WHERE device = $1", [Buffer.from(WEB_DEVICE, "base64url")])
    .then((result) => result.rows);

function read(backend: TestBackend, token: string, target: string) {
  return backend.send({ method: "GET", target, headers: [bearer(token)] });
}

describe("an approval's web is its head's word (rule 136)", () => {
  it("web_approval_head_must_list_the_device_as_web: a head and `web` agree, either way, or the approval is refused before anything is stored", async () => {
    const { backend, phone } = await started();
    const listed = b64(addingHead(backend, 10 * DAY_MS));
    const plain = b64(fakeHead({ seq: 1, devices: [PHONE, LAPTOP, WEB_DEVICE], salt: "dev-a" }));
    const first = await offeredByJoiner(backend, phone, "device", "joiner-1");
    const approval = (pairing: { id: string }, body: Record<string, unknown>) =>
      approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: WEB_DEVICE, ...body }), {
        presence: true,
      });
    // `web` with a head that lists the device as a full device, and no `web` with a head that lists it as a web entry.
    expect((await approval(first, { head: plain, web: true })).json).toEqual({ error: "wrong_device" });
    expect((await approval(first, { head: listed })).json).toEqual({ error: "wrong_device" });
    const stored = await backend.pool.query("SELECT state, web FROM api.pairings");
    expect(stored.rows).toEqual([{ state: "offered", web: false }]);
    // And each, agreeing with its head, goes through; so does a web join that carries no head (rule 136 does not require one).
    expect((await approval(first, { head: listed, web: true })).json).toEqual({});
    const second = await offeredByJoiner(backend, phone, "device", "joiner-2");
    expect((await approval(second, { head: plain })).json).toEqual({});
    const third = await offeredByJoiner(backend, phone, "device", "joiner-3");
    expect((await approval(third, { web: true })).json).toEqual({});
    // The same body again, answered as the first time.
    expect((await approval(first, { head: listed, web: true })).json).toEqual({});
    expect((await backend.pool.query("SELECT web FROM api.pairings ORDER BY made, id")).rows.map((row) => row.web).sort()).toEqual([false, true, true]);
  });
});

describe("a web device's session (rule 148)", () => {
  it("web_session_ends_30_days_after_the_approval: the pairing's session is capped at the claim, and a renewal cannot pass it", async () => {
    const { backend, phone } = await started();
    const { pairing, approvedAt, answer } = await approved(backend, phone, { web: true });
    expect(answer).toEqual({});
    backend.clock.now += 60_000;
    const session = await claim(backend, pairing);
    const [row] = await webRow(backend);
    // No stored head lists the device yet: the cap is the approval's 30 days, and the session is a web device's already, idle for 7 days at most.
    expect(row).toMatchObject({ web: true, ends: approvedAt + 30 * DAY_MS, expires: backend.clock.now + 7 * DAY_MS });
    expect(session.expires).toBe(backend.clock.now + 15 * 60_000);
    // Renewed through the month, it stays alive; at the cap it is unauthenticated, however recently it was renewed.
    for (const day of [6, 12, 18, 24, 29]) {
      backend.clock.now = approvedAt + day * DAY_MS;
      expect((await backend.send(json("POST", "/auth/token", { session: session.session }))).status).toBe(200);
    }
    expect((await webRow(backend))[0]).toMatchObject({ ends: approvedAt + 30 * DAY_MS, expires: approvedAt + 30 * DAY_MS });
    backend.clock.now = approvedAt + 30 * DAY_MS;
    expect((await backend.send(json("POST", "/auth/token", { session: session.session }))).json).toEqual({ error: "unauthenticated" });
  });

  it("web_session_held_to_the_allow_list_before_its_head_is_stored: from the claim, it reaches the vault's records and the chain, not the rest", async () => {
    const { backend, phone } = await started();
    const { pairing } = await approved(backend, phone, { web: true });
    const session = await claim(backend, pairing);
    for (const target of ["/v1/records/core/note", "/v1/records/files/doc", "/v1/devices", "/v1/epochs", "/v1/usage"]) {
      expect((await read(backend, session.backendToken, target)).json, target).toEqual(WRONG_DEVICE);
    }
    expect((await read(backend, session.backendToken, "/v1/records/vault/login")).status).toBe(200);
    expect((await read(backend, session.backendToken, "/v1/bundle")).status).toBe(200);
    // Routes that change the keys: refused, and a head is taken only as the next test says.
    const post = (head: Uint8Array) =>
      backend.send({ ...json("POST", "/v1/bundle", { head: b64(head) }), headers: [bearer(session.backendToken), ["content-type", "application/json"]] });
    expect((await post(fakeHead({ seq: 1, devices: [PHONE, LAPTOP], salt: "dev-a" }))).json).toEqual(WRONG_DEVICE);
    // A session the approval gave without `web`, and no head lists, is the full device's it was before.
    const other = await approved(backend, phone, { device: b64(bytesOf("another device", 16)) }, "other");
    expect(other.answer).toEqual({});
    const full = await claim(backend, other.pairing);
    expect((await read(backend, full.backendToken, "/v1/records/core/note")).status).toBe(200);
  });

  it("web_session_posts_only_its_own_head_once: the head that adds exactly its device is taken, any other head, and a second one, are not", async () => {
    const { backend, phone } = await started();
    const { pairing } = await approved(backend, phone, { web: true });
    const session = await claim(backend, pairing);
    const post = (head: Uint8Array) =>
      backend.send({ ...json("POST", "/v1/bundle", { head: b64(head) }), headers: [bearer(session.backendToken), ["content-type", "application/json"]] });
    const other = b64(bytesOf("another device", 16));
    // Not its own entry: a head that adds another device, one that adds it as a full device, one that adds both, and one that drops a device.
    const refused = [
      fakeHead({ seq: 1, devices: [PHONE, LAPTOP, other], web: [other], webUntil: [backend.clock.now + DAY_MS], salt: "a" }),
      fakeHead({ seq: 1, devices: [PHONE, LAPTOP, WEB_DEVICE], salt: "b" }),
      fakeHead({ seq: 1, devices: [PHONE, LAPTOP, WEB_DEVICE, other], web: [WEB_DEVICE], webUntil: [backend.clock.now + DAY_MS], salt: "c" }),
      fakeHead({ seq: 1, devices: [PHONE, WEB_DEVICE], web: [WEB_DEVICE], webUntil: [backend.clock.now + DAY_MS], salt: "d" }),
    ];
    for (const head of refused) {
      expect((await post(head)).json).toEqual(WRONG_DEVICE);
    }
    const taken = await post(addingHead(backend, 10 * DAY_MS));
    expect(taken.json).toMatchObject({ seq: 1 });
    // Stored, the device is a web entry of the newest head: the session is held to the table and posts no more.
    expect((await post(addingHead(backend, 10 * DAY_MS, { seq: 2, salt: "again" }))).json).toEqual(WRONG_DEVICE);
  });

  it("web_session_head_leaves_other_web_entries_as_they_were: a second web device's head that moves the first's expiry is refused, one that leaves it is taken", async () => {
    const { backend, phone } = await started();
    const first = await approved(backend, phone, { web: true });
    await claim(backend, first.pairing);
    expect((await postHead(backend, phone.user.token, addingHead(backend, 10 * DAY_MS))).status).toBe(200);
    const second = b64(bytesOf("second web device", 16));
    const again = await approved(backend, phone, { web: true, device: second }, "second");
    const session = await claim(backend, again.pairing);
    const post = (head: Uint8Array) =>
      backend.send({ ...json("POST", "/v1/bundle", { head: b64(head) }), headers: [bearer(session.backendToken), ["content-type", "application/json"]] });
    const adding = (firstUntil: number) =>
      fakeHead({
        seq: 2,
        devices: [PHONE, LAPTOP, WEB_DEVICE, second],
        web: [WEB_DEVICE, second],
        webUntil: [firstUntil, backend.clock.now + DAY_MS],
        salt: `s-${firstUntil}`,
      });
    expect((await post(adding(backend.clock.now + 400 * DAY_MS))).json).toEqual(WRONG_DEVICE);
    expect((await post(adding(backend.clock.now + 10 * DAY_MS))).json).toMatchObject({ seq: 2 });
  });

  it("web_session_proof_by_another_device_refused: a web session proves by its own device alone", async () => {
    const { backend, phone } = await started();
    const { pairing } = await approved(backend, phone, { web: true });
    const session = await claim(backend, pairing);
    const asPhone = backend.send(appWrite(backend, session.backendToken, PHONE, { method: "GET", target: `/v1/scope-wraps/${PHONE}` }));
    expect((await asPhone).json).toEqual(WRONG_DEVICE);
    // Its own device's proof reaches its own wraps, once a stored head lists the entry (before it, the proof is an unknown key's).
    expect((await backend.send(appWrite(backend, session.backendToken, WEB_DEVICE, { method: "GET", target: `/v1/scope-wraps/${WEB_DEVICE}` }))).json).toEqual({
      error: "proof_refused",
      detail: "unknown_key",
    });
    expect((await postHead(backend, phone.user.token, addingHead(backend, 10 * DAY_MS))).status).toBe(200);
    expect((await backend.send(appWrite(backend, session.backendToken, WEB_DEVICE, { method: "GET", target: `/v1/scope-wraps/${WEB_DEVICE}` }))).json).toEqual({
      wraps: [],
    });
  });

  it("web_session_capped_at_until_and_moves_with_a_renewal_head: a stored head caps every session of the entry, and a renewal head moves the cap", async () => {
    const { backend, phone } = await started();
    const { pairing, approvedAt } = await approved(backend, phone, { web: true });
    const session = await claim(backend, pairing);
    // The head that adds the entry lists an `until` ten days out: the session ends then, sooner than the approval's 30 days.
    const until = backend.clock.now + 10 * DAY_MS;
    expect((await postHead(backend, phone.user.token, addingHead(backend, 10 * DAY_MS))).status).toBe(200);
    expect((await webRow(backend))[0]).toMatchObject({ web: true, ends: until, expires: until - 3 * DAY_MS });
    // A renewal head (crypto objects rule 251) moves the cap with it; the session's own expiry grows only when it is renewed.
    backend.clock.now += 5 * DAY_MS;
    const later = await devSignIn(backend, "dev-a");
    const renewed = fakeHead({ seq: 2, devices: [PHONE, LAPTOP, WEB_DEVICE], web: [WEB_DEVICE], webUntil: [until + 20 * DAY_MS], salt: "dev-a-2" });
    expect((await postHead(backend, later.token, renewed)).status).toBe(200);
    expect((await webRow(backend))[0]).toMatchObject({ ends: until + 20 * DAY_MS, expires: until - 3 * DAY_MS });
    expect((await backend.send(json("POST", "/auth/token", { session: session.session }))).status).toBe(200);
    expect((await webRow(backend))[0]).toMatchObject({
      ends: until + 20 * DAY_MS,
      expires: backend.clock.now + 7 * DAY_MS,
    });
    expect(approvedAt).toBeLessThan(until);
  });

  it("makes a session a web device's when the head is stored, however its approval said: an approval without `web` that the head names", async () => {
    const { backend, phone } = await started();
    const { pairing, answer } = await approved(backend, phone, {});
    expect(answer).toEqual({});
    await claim(backend, pairing);
    expect((await webRow(backend))[0]).toMatchObject({ web: false });
    expect((await postHead(backend, phone.user.token, addingHead(backend, 10 * DAY_MS))).status).toBe(200);
    const [row] = await webRow(backend);
    expect(row).toMatchObject({ web: true, ends: backend.clock.now + 10 * DAY_MS });
  });

  it("is a web device's from the claim when the newest head already lists the device, ending with the entry's `until` if that is sooner than 30 days", async () => {
    const { backend, phone } = await started();
    expect((await postHead(backend, phone.user.token, addingHead(backend, 40_000))).status).toBe(200);
    const { pairing, approvedAt } = await approved(backend, phone, {});
    backend.clock.now += 10_000;
    const session = await claim(backend, pairing);
    expect((await webRow(backend))[0]).toMatchObject({ web: true, ends: approvedAt + 40_000, expires: approvedAt + 40_000 });
    expect(session.expires).toBe(backend.clock.now + 15 * 60_000 > approvedAt + 40_000 ? approvedAt + 40_000 : backend.clock.now + 15 * 60_000);
    expect((await read(backend, session.backendToken, "/v1/records/core/note")).json).toEqual(WRONG_DEVICE);
  });

  it("gives no session for an entry that has lapsed by the claim", async () => {
    const { backend, phone } = await started();
    expect((await postHead(backend, phone.user.token, addingHead(backend, 20_000))).status).toBe(200);
    const { pairing } = await approved(backend, phone, {});
    backend.clock.now += 30_000;
    const answered = (await poll(backend, pairing)).json;
    expect(answered).toMatchObject({ state: "claimed" });
    expect(answered).not.toHaveProperty("session");
    expect(await webRow(backend)).toEqual([]);
  });
});

// The session a browser's web login keeps is what its chats read the account's own line and talk card with (rules 148, 204 and 237; the app's
// core/people/own-line.ts `readOwnRecord`, which session/owner.ts hands a browser's chats): the pairing's own session, from the claim and after its head is
// stored, as the app pages it, and parsed as the app parses it. Another account's record stays out of its reach. It fails with `get_person` taken out of the
// web device's table (./web-device.ts `WEB_VAULT_ROUTES`).
describe("a web login's session reads its own record for its chats (rules 148, 204 and 237; chats spec, rule 55)", () => {
  it("web_login_reads_own_person: the claimed session reads its own account's line and newest talk card, paged as the app pages it, and no other account's", async () => {
    const { backend, phone } = await started();
    const account = b64(phone.account);
    const statement = fakeStatement({ account, n: 0, step: "first", seq: 0, at: backend.clock.now });
    expect((await approverWrite(backend, phone, json("PUT", "/v1/people/line", { statement: b64(statement) }), { device: PHONE })).status).toBe(200);
    const card = fakeTalkCard({ account, n: 1 });
    expect((await approverWrite(backend, phone, json("PUT", "/v1/people/talk-card", { card: b64(card) }), { device: PHONE })).status).toBe(200);
    // Another person, related to this one by a contact row, so a full device of this account would be served their record.
    const otherPhone = deviceId(7);
    const other = await approver(backend, "dev-b", [otherPhone]);
    await backend.pool.query("INSERT INTO api.contacts (user_id, contact, made) VALUES ($1, $2, 0)", [phone.user.user, other.account]);
    const { pairing } = await approved(backend, phone, { web: true });
    const session = await claim(backend, pairing);
    const reads = async () => {
      // the app's first page, from number 0, and the page past the line's end
      const first = await read(backend, session.backendToken, `/v1/people/${account}?n=0`);
      const parsed = responseSchemas.get_person.safeParse(first.json);
      expect([first.status, parsed.success]).toEqual([200, true]);
      expect(parsed.data).toMatchObject({ account, line: [b64(statement)], talk: b64(card) });
      expect((await read(backend, session.backendToken, `/v1/people/${account}?n=1`)).status).toBe(200);
      expect((await read(backend, session.backendToken, `/v1/people/${b64(other.account)}`)).json).toEqual(WRONG_DEVICE);
    };
    // from the claim, before the head that lists the device is stored
    await reads();
    // and once it is, as the web device's for good
    const posted = await backend.send({
      ...json("POST", "/v1/bundle", { head: b64(addingHead(backend, 10 * DAY_MS)) }),
      headers: [bearer(session.backendToken), ["content-type", "application/json"]],
    });
    expect(posted.json).toMatchObject({ seq: 1 });
    expect((await webRow(backend))[0]).toMatchObject({ web: true });
    await reads();
  });
});

describe("a web device's tokens (rule 148)", () => {
  it("web_session_token_carries_vault_claim: both tokens say `vault`, and so does every renewal; the backend takes its own", async () => {
    const { backend, phone } = await started();
    const { pairing } = await approved(backend, phone, { web: true });
    const session = await claim(backend, pairing);
    for (const token of [session.backendToken, session.edgeToken]) {
      const parsed = parseSessionToken(token);
      expect(parsed.ok && parsed.claims.vault).toBe(true);
    }
    expect((await read(backend, session.backendToken, "/v1/records/vault/login")).status).toBe(200);
    backend.clock.now += 20 * 60_000;
    const renewed = (await backend.send(json("POST", "/auth/token", { session: session.session }))).json as { backendToken: string; edgeToken: string };
    for (const token of [renewed.backendToken, renewed.edgeToken]) {
      const parsed = parseSessionToken(token);
      expect(parsed.ok && parsed.claims.vault).toBe(true);
    }
  });

  it("full_device_token_has_none: a device's pairing without `web`, and a dev sign-in, carry no vault claim", async () => {
    const { backend, phone } = await started();
    const { pairing } = await approved(backend, phone, {});
    const session = await claim(backend, pairing);
    for (const token of [session.backendToken, session.edgeToken, phone.user.token]) {
      const parsed = parseSessionToken(token);
      expect(parsed.ok && parsed.claims.vault).toBeUndefined();
    }
  });
});
