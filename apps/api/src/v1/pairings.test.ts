// Rules 127 to 133, 136, 137, 139 and 142 against the real backend, with the fake core's heads, proofs and place tokens: a new device joins
// through the person's phone, end to end, and every route's refusals, retries, races and limits around it.
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, json, type TestBackend } from "../test/backend.ts";
import { type FakeHead, fakeHead, fakePlace } from "../test/fake-core.ts";
import { appWrite, postHead } from "../test/fake-requests.ts";
import {
  approver,
  approverRead,
  approverWrite,
  b64,
  bytesOf,
  type JoinerPairing,
  joinerMakes,
  joinerSend,
  LAPTOP,
  NEW_DEVICE,
  offeredByJoiner,
  offerOf,
  PHONE,
  PHONE_TOKEN,
  pairingBackend,
  placeToken,
  poll,
  WEB_DEVICE,
} from "../test/pairing.ts";
import { sweepPairings } from "./pairings.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function started(options: Parameters<typeof pairingBackend>[0] = {}) {
  const made = await pairingBackend(options);
  backends.push(made.backend);
  return made;
}

describe("a new device joins by showing its code", () => {
  it("relays the shares and boxes, gives the device a session as a sign-in gives, and lists it once it registers", async () => {
    const { backend, fcm } = await started();
    const phone = await approver(backend);
    const ya = b64(bytesOf("Ya", 32));
    const yb = b64(bytesOf("Yb", 32));
    const pairing = { id: b64(bytesOf("pairing", 16)), ticket: b64(bytesOf("ticket", 32)) };
    const exp = backend.clock.now + 60_000;
    const made = await joinerSend(backend, "POST", "/v1/pairings", { id: pairing.id, kind: "device", exp, share: ya, ticket: pairing.ticket });
    expect(made.json).toEqual({ id: pairing.id, lookup: expect.stringMatching(/^[2-9A-HJKMNP-Z]{4}$/), exp });
    const lookup = String(made.json?.lookup);

    const found = await approverRead(backend, phone, `/v1/pairings/find/${lookup}`);
    expect(found.json).toEqual({ id: pairing.id, kind: "device", initiator: "joiner", exp, share: ya });
    expect((await poll(backend, pairing)).json).toEqual({ state: "open" });

    expect((await approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/answer`, { share: yb }))).json).toEqual({});
    expect((await poll(backend, pairing)).json).toEqual({ state: "answered", share: yb });
    // The lookup finds it no more once answered.
    expect((await approverRead(backend, phone, `/v1/pairings/find/${lookup}`)).json).toEqual({ error: "pairing_not_found" });

    const offer = offerOf(backend, pairing);
    expect((await joinerSend(backend, "POST", `/v1/pairings/${pairing.id}/offer`, offer)).json).toEqual({});
    expect((await approverRead(backend, phone, `/v1/pairings/${pairing.id}`)).json).toEqual({
      id: pairing.id,
      kind: "device",
      initiator: "joiner",
      exp,
      state: "offered",
      offer: offer.offer,
      place: { country: "DE", region: "Berlin", city: "Berlin" },
    });

    const transfer = b64(bytesOf("transfer box", 300));
    const approval = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer, device: NEW_DEVICE });
    expect((await approverWrite(backend, phone, approval, { presence: true })).json).toEqual({});
    expect(fcm.sent).toEqual([{ target: { token: PHONE_TOKEN, environment: undefined, sealed: false }, kind: "device", notice: undefined }]);

    const claimed = await poll(backend, pairing);
    expect(claimed.json).toEqual({
      state: "claimed",
      share: yb,
      transfer,
      session: {
        session: expect.any(String),
        backendToken: expect.any(String),
        edgeToken: expect.any(String),
        expires: expect.any(Number),
        user: phone.user.user,
      },
    });
    const session = claimed.json?.session as { session: string; backendToken: string; edgeToken: string };
    // A poll whose answer was lost loses nothing: the same session again.
    expect(((await poll(backend, pairing)).json?.session as { session?: string } | undefined)?.session).toBe(session.session);
    const edge = parseSessionToken(session.edgeToken);
    expect(edge.ok && edge.claims.grant).toBeUndefined();
    expect((await approverRead(backend, phone, `/v1/pairings/${pairing.id}`)).json).toMatchObject({ state: "claimed" });

    // The new device posts the transfer's head itself and registers, with its own session.
    const joined = { user: { ...phone.user, token: session.backendToken } };
    expect((await postHead(backend, session.backendToken, fakeHead({ seq: 1, devices: [PHONE, LAPTOP, NEW_DEVICE] }))).status).toBe(200);
    const registered = await backend.send(appWrite(backend, session.backendToken, NEW_DEVICE, json("PUT", `/v1/devices/${NEW_DEVICE}`, { platform: "ios" })));
    expect(registered.status).toBe(200);
    const listed = await approverRead(backend, joined, "/v1/devices");
    expect(listed.json).toMatchObject({
      devices: expect.arrayContaining([expect.objectContaining({ device: NEW_DEVICE, platform: "ios", added: backend.clock.now, by: PHONE })]),
    });
    // Its session renews as a sign-in's does.
    expect((await backend.send(json("POST", "/auth/token", { session: session.session }))).status).toBe(200);
  });

  it("answers the join notice of the device it approves, keeps every ask for the limits, and leaves an older ask of another device standing", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await offeredByJoiner(backend, phone, "device");
    const joiner = Buffer.alloc(16, 1);
    const other = Buffer.alloc(16, 2);
    const stale = Buffer.alloc(16, 3);
    const now = backend.clock.now;
    for (const [session, at] of [
      [other, now - 3000],
      [joiner, now - 2000],
      [joiner, now - 1000],
      [stale, 1],
    ] as const) {
      await backend.pool.query("INSERT INTO api.join_notices (user_id, session, at) VALUES ($1, $2, $3)", [phone.user.user, session, at]);
    }
    const rows = async () =>
      (await backend.pool.query("SELECT session, answered FROM api.join_notices ORDER BY at")).rows.map((row: { session: Buffer; answered: string | null }) => [
        row.session[0],
        row.answered === null ? null : Number(row.answered),
      ]);
    expect(await rows()).toEqual([
      [3, null],
      [2, null],
      [1, null],
      [1, null],
    ]);
    await approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE }), {
      presence: true,
    });
    // the joiner's asks are marked answered and every row stays, so the day's count holds; the other device's ask, and one from before, are not
    expect(await rows()).toEqual([
      [3, null],
      [2, null],
      [1, now],
      [1, now],
    ]);
    expect(((await approverRead(backend, phone, "/v1/join-notice")).json as { at?: number }).at).toBe(now - 3000);
  });

  it("does not give back the room an ask used: a device whose ask an approval answered is still limited", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const newcomer = await devSignIn(backend, "dev-a");
    const ask = () => backend.send({ method: "POST", target: "/v1/join-notice", headers: [bearer(newcomer.token)], body: "" });
    const pairing = await offeredByJoiner(backend, phone, "device");
    expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(200);
    await approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE }), {
      presence: true,
    });
    expect(((await approverRead(backend, phone, "/v1/join-notice")).json as { at?: number }).at).toBeUndefined();
    // a device's third ask in ten minutes is refused whether or not the earlier two were answered
    expect((await ask()).status).toBe(429);
  });

  it("keeps nothing of a pairing in its log lines but the route, status, code, kind and state", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await offeredByJoiner(backend, phone, "device");
    await approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE }), {
      presence: true,
    });
    const claimed = await poll(backend, pairing);
    const session = claimed.json?.session as Record<string, string>;
    const secrets = [
      pairing.id,
      pairing.lookup,
      pairing.ticket,
      b64(bytesOf("joiner Ya", 32)),
      b64(bytesOf("joiner Yb", 32)),
      b64(bytesOf("joiner offer box", 120)),
      "Berlin",
      "192.0.2.10",
      session.session,
      session.backendToken,
      session.edgeToken,
    ];
    const lines = backend.logged.map((line) => JSON.stringify(line));
    for (const secret of secrets) {
      expect(lines.filter((line) => line.includes(String(secret)))).toEqual([]);
    }
    const requests = backend.logged.filter((line) => line.event === "request" && String(line.fields.route).includes("pairing"));
    expect(requests.length).toBeGreaterThan(0);
    for (const line of requests) {
      const named = Object.entries(line.fields).flatMap(([key, value]) => (value === undefined ? [] : [key]));
      expect(named.filter((key) => !["route", "caller", "user", "status", "code", "kind", "state", "ms"].includes(key))).toEqual([]);
    }
    expect(requests.some((line) => line.fields.kind === "device" && line.fields.state === "claimed")).toBe(true);
  });
});

describe("a new device joins by scanning the approver's code", () => {
  it("takes the joiner's share with its offer, which the approver reads, and claims as the other way does", async () => {
    const { backend } = await started();
    const desktop = await approver(backend);
    const id = b64(bytesOf("desktop pairing", 16));
    const ya = b64(bytesOf("desktop Ya", 32));
    const made = await approverWrite(backend, desktop, json("POST", "/v1/pairings", { id, kind: "device", exp: backend.clock.now + 60_000, share: ya }));
    expect(made.status).toBe(200);
    const lookup = String(made.json?.lookup);
    // An app finding an approver's pairing is on the initiator's side.
    expect((await approverRead(backend, desktop, `/v1/pairings/find/${lookup}`)).json).toEqual({ error: "wrong_role" });
    expect((await joinerSend(backend, "GET", `/v1/pairings/find/${lookup}`)).json).toMatchObject({ id, initiator: "approver", share: ya });

    const ticket = b64(bytesOf("phone ticket", 32));
    const yb = b64(bytesOf("phone Yb", 32));
    const offer = { ...offerOf(backend, { ticket }), share: yb };
    expect((await joinerSend(backend, "POST", `/v1/pairings/${id}/offer`, offer)).json).toEqual({});
    // Sent again with the same body: answered as the first time. Another responder: taken.
    expect((await joinerSend(backend, "POST", `/v1/pairings/${id}/offer`, offer)).json).toEqual({});
    const other = { ...offer, ticket: b64(bytesOf("other ticket", 32)) };
    expect((await joinerSend(backend, "POST", `/v1/pairings/${id}/offer`, other)).json).toEqual({ error: "pairing_taken" });
    expect((await approverRead(backend, desktop, `/v1/pairings/${id}`)).json).toMatchObject({ state: "offered", share: yb, offer: offer.offer });

    const approval = json("POST", `/v1/pairings/${id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE });
    expect((await approverWrite(backend, desktop, approval, { presence: true })).json).toEqual({});
    expect((await poll(backend, { id, ticket })).json).toMatchObject({ state: "claimed", transfer: b64(bytesOf("box", 40)) });
    expect((await poll(backend, { id, ticket: b64(bytesOf("other ticket", 32)) })).json).toEqual({ error: "pairing_not_found" });
  });
});

describe("the pairing routes' refusals", () => {
  it("refuses an exp outside 30 to 90 seconds, then an id taken before, even by a pairing since declined", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const body = { id: b64(bytesOf("taken", 16)), kind: "device", share: b64(bytesOf("Ya", 32)), ticket: b64(bytesOf("t", 32)) };
    expect((await joinerSend(backend, "POST", "/v1/pairings", { ...body, exp: backend.clock.now + 29_999 })).json).toEqual({ error: "stale_request" });
    expect((await joinerSend(backend, "POST", "/v1/pairings", { ...body, exp: backend.clock.now + 90_001 })).json).toEqual({ error: "stale_request" });
    expect((await joinerSend(backend, "POST", "/v1/pairings", { ...body, exp: backend.clock.now + 30_000 })).status).toBe(200);
    expect((await joinerSend(backend, "POST", "/v1/pairings", { ...body, exp: backend.clock.now + 60_000 })).json).toEqual({ error: "pairing_taken" });
    const { ticket: _ticket, ...app } = body;
    const byApp = await approverWrite(backend, phone, json("POST", "/v1/pairings", { ...app, exp: backend.clock.now + 60_000 }));
    expect(byApp.json).toEqual({ error: "pairing_taken" });
  });

  it("finds a lookup only while its code works, and only for the other side", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await joinerMakes(backend, "device");
    expect((await joinerSend(backend, "GET", `/v1/pairings/find/${pairing.lookup}`)).json).toEqual({ error: "wrong_role" });
    backend.clock.now += 60_000;
    expect((await approverRead(backend, phone, `/v1/pairings/find/${pairing.lookup}`)).status).toBe(200);
    backend.clock.now += 1;
    expect((await approverRead(backend, phone, `/v1/pairings/find/${pairing.lookup}`)).json).toEqual({ error: "pairing_not_found" });
  });

  it("refuses an offer before the answer, an answer from the joiner's side, and a pairing past its time", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await joinerMakes(backend, "device");
    expect((await joinerSend(backend, "POST", `/v1/pairings/${pairing.id}/offer`, offerOf(backend, pairing))).json).toEqual({ error: "wrong_state" });
    const id = b64(bytesOf("approver's", 16));
    await approverWrite(backend, phone, json("POST", "/v1/pairings", { id, kind: "device", exp: backend.clock.now + 60_000, share: b64(bytesOf("Ya", 32)) }));
    const answer = await approverWrite(backend, phone, json("POST", `/v1/pairings/${id}/answer`, { share: b64(bytesOf("Yb", 32)) }));
    expect(answer.json).toEqual({ error: "wrong_role" });
    backend.clock.now += 300_000;
    expect((await poll(backend, pairing)).json).toEqual({ error: "pairing_not_found" });
    expect(await sweepPairings(backend.pool, backend.clock.now)).toBe(2);
    expect((await backend.pool.query("SELECT 1 FROM api.pairings")).rowCount).toBe(0);
  });

  it("refuses a place token the edge didn't sign, one too old, and one signed with the key-release Worker's key", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await joinerMakes(backend, "device");
    await approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/answer`, { share: b64(bytesOf("Yb", 32)) }));
    const offer = offerOf(backend, pairing);
    const send = (place: unknown) => joinerSend(backend, "POST", `/v1/pairings/${pairing.id}/offer`, { ...offer, place });
    expect((await send({ ...offer.place, city: "Paris" })).json).toEqual({ error: "place_refused" });
    expect((await send(placeToken(backend, backend.clock.now - 120_001))).json).toEqual({ error: "place_refused" });
    const keyrelease = fakePlace(backend.environment, backend.keyreleaseKey.publicKey, { country: "DE", at: backend.clock.now, key: "keyrelease-1" });
    expect((await send(keyrelease)).json).toEqual({ error: "place_refused" });
    expect((await send(placeToken(backend, backend.clock.now - 120_000))).json).toEqual({});
  });

  it("answers another user's pairing as none, and needs a presence key's proof to approve", async () => {
    const { backend } = await started();
    const phone = await approver(backend, "dev-a");
    const other = await approver(backend, "dev-b");
    const pairing = await offeredByJoiner(backend, phone, "device");
    expect((await approverRead(backend, other, `/v1/pairings/${pairing.id}`)).json).toEqual({ error: "pairing_not_found" });
    const approval = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE });
    expect((await approverWrite(backend, other, approval, { presence: true })).json).toEqual({ error: "pairing_not_found" });
    expect((await approverWrite(backend, phone, approval)).json).toEqual({ error: "proof_refused", detail: "wrong_key_role" });
    const grant = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), grant: b64(bytesOf("grant", 64)) });
    expect((await approverWrite(backend, phone, grant, { presence: true })).json).toEqual({ error: "invalid_request" });
    expect((await approverWrite(backend, phone, approval, { presence: true })).json).toEqual({});
    // The same approval again: answered as the first time, and the notice goes once.
    expect((await approverWrite(backend, phone, approval, { presence: true })).json).toEqual({});
  });

  it("takes a background key's proof for a device only with the head that adds exactly it, signed by a presence key of the same device (rule 136)", async () => {
    const { backend } = await started();
    const phone = await approver(backend, "dev-a");
    const pairing = await offeredByJoiner(backend, phone, "device");
    const approval = (head: FakeHead) =>
      json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE, head: b64(fakeHead(head)) });
    const next: FakeHead = { seq: 1, devices: [PHONE, LAPTOP, NEW_DEVICE], salt: "dev-a", changeBy: PHONE, changeAt: backend.clock.now };
    const { changeBy: _bare, ...unsigned } = next;
    const background = (head: FakeHead) => approverWrite(backend, phone, approval(head)).then((answer) => answer.json);
    expect(await background(unsigned)).toEqual({ error: "proof_refused", detail: "wrong_key_role" });
    expect(await background({ ...next, changeBy: LAPTOP })).toEqual({ error: "proof_refused", detail: "wrong_device" });
    expect(await background({ ...next, devices: [PHONE, LAPTOP, b64(bytesOf("another", 16))] })).toEqual({ error: "proof_refused", detail: "change_mismatch" });
    expect(await background({ ...next, devices: [PHONE, NEW_DEVICE] })).toEqual({ error: "proof_refused", detail: "change_mismatch" });
    expect(await background({ ...next, seq: 2 })).toEqual({ error: "proof_refused", detail: "chain_broken" });
    // A statement made more than two minutes from now, before or after, is not one made just now (a leftover, or a forgery of the time).
    expect(await background({ ...next, changeAt: backend.clock.now - 120_001 })).toEqual({ error: "proof_refused", detail: "stale_statement" });
    expect(await background({ ...next, changeAt: backend.clock.now + 120_001 })).toEqual({ error: "proof_refused", detail: "stale_statement" });
    // None of those recorded anything: the head that does add it goes through, with a proof by a key without presence.
    expect(await background(next)).toEqual({});
    // The same body again (the answer was lost): answered as the first time, and the head recorded once.
    const stored = await backend.pool.query("SELECT count(*)::int AS n FROM api.pairings WHERE head_id IS NOT NULL");
    expect(stored.rows).toEqual([{ n: 1 }]);
    backend.clock.now += 1_000;
    expect(await background(next)).toEqual({});
  });

  it("takes a head for one pairing only, whether the two approvals come one after the other or together", async () => {
    const { backend } = await started();
    const phone = await approver(backend, "dev-a");
    const first = await offeredByJoiner(backend, phone, "device", "joiner-1");
    const second = await offeredByJoiner(backend, phone, "device", "joiner-2");
    const head = b64(fakeHead({ seq: 1, devices: [PHONE, LAPTOP, NEW_DEVICE], salt: "dev-a", changeBy: PHONE, changeAt: backend.clock.now }));
    const approval = (id: string) => json("POST", `/v1/pairings/${id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE, head });
    expect((await approverWrite(backend, phone, approval(first.id))).json).toEqual({});
    expect((await approverWrite(backend, phone, approval(second.id))).json).toEqual({ error: "proof_refused", detail: "head_used" });
    // Two together: one of them is taken and the other refused, by the index.
    const third = await offeredByJoiner(backend, phone, "device", "joiner-3");
    const fourth = await offeredByJoiner(backend, phone, "device", "joiner-4");
    const head2 = b64(fakeHead({ seq: 1, devices: [PHONE, LAPTOP, NEW_DEVICE], salt: "dev-a-2", changeBy: PHONE, changeAt: backend.clock.now }));
    const together = (id: string) => json("POST", `/v1/pairings/${id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE, head: head2 });
    const answers = await Promise.all([approverWrite(backend, phone, together(third.id)), approverWrite(backend, phone, together(fourth.id))]);
    const bodies = answers.map((answer) => answer.json);
    expect(bodies).toContainEqual({});
    expect(bodies).toContainEqual({ error: "proof_refused", detail: "head_used" });
  });

  it("refuses an approval a web entry's key proved, of a device or of a browser's grant, whichever role signed it, and takes the phone's", async () => {
    const { backend } = await started();
    const phone = await approver(backend, "dev-a", [PHONE, LAPTOP, WEB_DEVICE], [WEB_DEVICE]);
    const pairing = await offeredByJoiner(backend, phone, "device");
    const approval = json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE });
    const refused = { error: "proof_refused", detail: "wrong_device" };
    expect((await approverWrite(backend, phone, approval, { device: WEB_DEVICE, presence: true })).json).toEqual(refused);
    expect((await approverWrite(backend, phone, approval, { device: WEB_DEVICE })).json).toEqual(refused);
    // With a head that would pass for any other device: neither key of a web entry gets as far as the head.
    const headed = json("POST", `/v1/pairings/${pairing.id}/approval`, {
      transfer: b64(bytesOf("box", 40)),
      device: NEW_DEVICE,
      head: b64(fakeHead({ seq: 1, devices: [PHONE, LAPTOP, WEB_DEVICE, NEW_DEVICE], salt: "dev-a", changeBy: PHONE, changeAt: backend.clock.now })),
    });
    expect((await approverWrite(backend, phone, headed, { device: WEB_DEVICE, presence: true })).json).toEqual(refused);
    expect((await approverWrite(backend, phone, headed, { device: WEB_DEVICE })).json).toEqual(refused);
    // Nothing was recorded: the phone's approval of the same pairing still goes through.
    expect((await approverWrite(backend, phone, approval, { presence: true })).json).toEqual({});
    const browser = await offeredByJoiner(backend, phone, "browser", "chrome");
    const grant = json("POST", `/v1/pairings/${browser.id}/approval`, { transfer: b64(bytesOf("box", 40)), grant: b64(bytesOf("grant", 64)) });
    expect((await approverWrite(backend, phone, grant, { device: WEB_DEVICE })).json).toEqual(refused);
  });

  it("declines a pairing, which the joiner reads as declined until it would have been deleted", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await offeredByJoiner(backend, phone, "device");
    const decline = () => approverWrite(backend, phone, { method: "DELETE", target: `/v1/pairings/${pairing.id}` });
    expect((await decline()).json).toEqual({});
    expect((await decline()).json).toEqual({});
    expect((await poll(backend, pairing)).json).toEqual({ state: "declined" });
    const { rows } = await backend.pool.query("SELECT offer, country, initiator_share, responder_share FROM api.pairings");
    expect(rows).toEqual([{ offer: null, country: null, initiator_share: null, responder_share: null }]);
    backend.clock.now += 300_000;
    expect((await poll(backend, pairing)).json).toEqual({ error: "pairing_not_found" });
  });
});

describe("one responder, one claim", () => {
  it("takes one of two answers sent at once", async () => {
    const { backend } = await started();
    const ana = await approver(backend, "dev-a");
    const ben = await approver(backend, "dev-b");
    const pairing = await joinerMakes(backend, "device");
    const answers = await Promise.all(
      [ana, ben].map((who, index) =>
        approverWrite(backend, who, json("POST", `/v1/pairings/${pairing.id}/answer`, { share: b64(bytesOf(`Yb ${index}`, 32)) })),
      ),
    );
    expect(answers.map((answer) => answer.json).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([{ error: "pairing_taken" }, {}]);
  });

  it("makes one session for two polls that claim at once, and answers both with it", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await offeredByJoiner(backend, phone, "device");
    await approverWrite(backend, phone, json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: b64(bytesOf("box", 40)), device: NEW_DEVICE }), {
      presence: true,
    });
    const polls = await Promise.all([poll(backend, pairing), poll(backend, pairing)]);
    const secrets = polls.map((answer) => (answer.json?.session as { session?: string } | undefined)?.session);
    expect(secrets[0]).toBe(secrets[1]);
    const { rows } = await backend.pool.query("SELECT count(*)::int AS sessions FROM api.sessions WHERE method = 'pairing'");
    expect(rows).toEqual([{ sessions: 1 }]);
  });
});

describe("a poll and a purge", () => {
  // Waits until `count` statements are blocked on a lock, so the test can tell a request has queued behind a row it holds.
  async function waitingOnLocks(backend: TestBackend, count: number): Promise<void> {
    for (let tries = 0; tries < 500; tries += 1) {
      const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted");
      if ((rows[0] as { n: number }).n >= count) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`fewer than ${count} statements came to wait on a lock`);
  }

  it("never waits in a circle: a pairing bound to a user while the poll waits on it is polled again with that user's row first", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    const pairing = await joinerMakes(backend, "device");
    const id = Buffer.from(pairing.id, "base64url");
    // One transaction binds the pairing to the phone's user while holding it, as an answer does; the poll read it unbound and queues behind it.
    const binder = await backend.pool.connect();
    const purger = await backend.pool.connect();
    try {
      await binder.query("BEGIN");
      await binder.query("SELECT 1 FROM api.pairings WHERE id = $1 FOR UPDATE", [id]);
      await binder.query("UPDATE api.pairings SET user_id = $2 WHERE id = $1", [id, phone.user.user]);
      const polled = poll(backend, pairing);
      await waitingOnLocks(backend, 1);
      // Then a purge takes that user's row, as rule 121 does before it deletes the user's pairings, and the binder lets the pairing go. (The
      // stand-in takes it FOR NO KEY UPDATE: the binder's write holds a key-share lock on that row, which FOR UPDATE would wait on. The poll's
      // FOR UPDATE waits on either, so the circle is the same.)
      await purger.query("BEGIN");
      await purger.query("SELECT 1 FROM api.users WHERE id = $1 FOR NO KEY UPDATE", [phone.user.user]);
      await binder.query("COMMIT");
      // The poll now holds the pairing. Taking the user's row after it, as it once did, waited on the purge while the purge's delete of the
      // pairing waited on the poll; the database broke that circle by failing one of them. Now the poll lets the pairing go and queues on the user.
      await waitingOnLocks(backend, 1);
      await purger.query("DELETE FROM api.pairings WHERE user_id = $1", [phone.user.user]);
      await purger.query("COMMIT");
      const answer = await polled;
      expect(answer.status).toBe(404);
      expect(answer.json).toEqual({ error: "pairing_not_found" });
    } finally {
      await binder.query("ROLLBACK").catch(() => undefined);
      await purger.query("ROLLBACK").catch(() => undefined);
      binder.release();
      purger.release();
    }
  });
});

describe("the limits", () => {
  it("refuses a source's joiner requests past 150 a minute, with Retry-After, a lookup that finds nothing counting 5", async () => {
    const { backend } = await started();
    for (let index = 0; index < 30; index++) {
      expect((await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.20")).json).toEqual({ error: "pairing_not_found" });
    }
    const refused = await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.20");
    expect([refused.status, refused.json, refused.headers["retry-after"]]).toEqual([429, { error: "rate_limited" }, "60"]);
    // Another source has its own count, and a minute later the first one's is gone.
    expect((await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.21")).json).toEqual({ error: "pairing_not_found" });
    backend.clock.now += 60_000;
    expect((await joinerSend(backend, "GET", "/v1/pairings/find/2222", undefined, "192.0.2.20")).json).toEqual({ error: "pairing_not_found" });
  });

  it("refuses none of four joins behind one address that poll every 2 seconds for a minute, their pairings made in it", async () => {
    const { backend } = await started();
    const joins: JoinerPairing[] = [];
    for (const name of ["a", "b", "c", "d"]) {
      joins.push(await joinerMakes(backend, "browser", name));
    }
    for (let at = 0; at < 60_000; at += 2000) {
      backend.clock.now += 2000;
      for (const join of joins) {
        expect((await poll(backend, join)).json).toEqual({ state: "open" });
      }
    }
  });

  it("refuses an app's lookups once ten found nothing in a minute", async () => {
    const { backend } = await started();
    const phone = await approver(backend);
    for (let index = 0; index < 10; index++) {
      expect((await approverRead(backend, phone, "/v1/pairings/find/2222")).json).toEqual({ error: "pairing_not_found" });
    }
    const refused = await approverRead(backend, phone, "/v1/pairings/find/2222");
    expect([refused.status, refused.json]).toEqual([429, { error: "rate_limited" }]);
  });

  it("refuses a request with no credential on an app's route, and a session token on a joiner's", async () => {
    const { backend } = await started();
    const user = await devSignIn(backend, "dev-a");
    const pairing = b64(bytesOf("p", 16));
    expect((await joinerSend(backend, "GET", `/v1/pairings/${pairing}`)).json).toEqual({ error: "unauthenticated" });
    const polled = await backend.send(json("POST", `/v1/pairings/${pairing}/poll`, { ticket: b64(bytesOf("t", 32)) }, [bearer(user.token)]));
    expect(polled.json).toEqual({ error: "caller_not_allowed" });
  });
});
