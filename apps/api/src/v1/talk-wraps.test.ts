// Talk wraps at the backend (backend API rule 244, from change `talk-wraps`, with rules 148, 150, 151 and 121 as it amends them), against the real
// backend and its real Postgres with the fake core's heads, proofs, envelopes and cancel statements: who puts, reads and deletes one, the order of
// `put_talk_wrap`'s checks, a wrap put again replacing the one held, the 1024 a device holds, what a head that drops the device, a retire and the purge
// take, and the deployments that refuse all three. Each named guard is a test that fails when the line it names is reverted. Every account is a fake
// head's id: no real person's.
import { TALK_WRAPS_PER_DEVICE } from "@sylo/protocol/api/routes";
import { afterEach, describe, expect, it } from "vitest";
import type { Deployment } from "../config.ts";
import { bearer, devSignIn, emailSignIn, json, type TestBackend } from "../test/backend.ts";
import { fakeCancel, fakeEnvelope, fakeRecipient } from "../test/fake-core.ts";
import { appWrite, deviceId, postHead } from "../test/fake-requests.ts";
import { type Approver, approver, approverWrite, b64, LAPTOP, PHONE, pairingBackend, signedInApprover, WEB_DEVICE } from "../test/pairing.ts";
import { rowsOf } from "../test/people.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const OTHER_WEB = deviceId(6);
const WRONG_DEVICE = { error: "proof_refused", detail: "wrong_device" };
const CLOSED = { error: "card_refused", detail: "closed" };

interface World {
  readonly backend: TestBackend;
  readonly phone: Approver;
  readonly web: { readonly token: string };
}

async function started(options: Parameters<typeof pairingBackend>[0] = {}): Promise<TestBackend> {
  const { backend } = await pairingBackend(options);
  backends.push(backend);
  return backend;
}

/** A person whose phone and laptop are full devices and whose `web` devices are web entries, and the first web device's own session, tied to it. */
async function world(web: readonly string[] = [WEB_DEVICE], options: { readonly backend?: TestBackend; readonly name?: string } = {}): Promise<World> {
  const backend = options.backend ?? (await started({ deletionWaitMs: 60_000 }));
  const name = options.name ?? "dev-a";
  const phone = await approver(backend, name, [PHONE, LAPTOP, ...web], web);
  const session = await devSignIn(backend, name);
  const registered = await backend.send(appWrite(backend, session.token, WEB_DEVICE, json("PUT", `/v1/devices/${WEB_DEVICE}`, { platform: "web" })));
  expect(registered.status).toBe(200);
  return { backend, phone, web: session };
}

type Context = Record<string, string | number | Uint8Array>;

/** A talk wrap for `device`, `rotations` and `n`, as a full device seals one: the context of crypto objects rule 389, the entry's recipient. */
function wrap(w: World, options: { device?: string; rotations?: number; n?: number; recipient?: string; context?: Context; again?: boolean } = {}) {
  const { device = WEB_DEVICE, rotations = 0, n = 1 } = options;
  const recipient = fakeRecipient(options.recipient ?? device);
  const context = options.context ?? { use: "talk-wrap", account: w.phone.account, device: new Uint8Array(Buffer.from(device, "base64url")), rotations, n };
  // A fake envelope is its JSON, so `again` makes other bytes of the same header with a space after it, as a new sealing makes other bytes.
  const envelope = fakeEnvelope({ kid: recipient.kid, kem: recipient.kem, ctx: context });
  return { envelope: b64(options.again === true ? new Uint8Array([...envelope, 0x20]) : envelope) };
}

/** A full device (the phone unless `as` says) puts a talk wrap. */
function put(w: World, body: { envelope: string }, place: { device?: string; rotations?: number; n?: number; as?: string } = {}) {
  const { device = WEB_DEVICE, rotations = 0, n = 1, as = PHONE } = place;
  return approverWrite(w.backend, w.phone, json("PUT", `/v1/talk-wraps/${device}/${rotations}/${n}`, body), { device: as });
}

/** The web device reads its own talk wraps, with its background key's proof on its own session. */
function wrapsOf(w: World, device = WEB_DEVICE) {
  return w.backend.send(appWrite(w.backend, w.web.token, device, { method: "GET", target: `/v1/talk-wraps/${device}` }));
}

/** A full device (the phone unless `as` says) takes a web device's chats back. */
function takeBack(w: World, device = WEB_DEVICE, as = PHONE) {
  return approverWrite(w.backend, w.phone, { method: "DELETE", target: `/v1/talk-wraps/${device}` }, { device: as });
}

const held = (w: World) => rowsOf(w.backend, "talk_wraps", w.phone.user.user);

describe("put_talk_wrap (rule 244)", () => {
  it("put_talk_wrap_by_web_entry_refused: a full device puts one, a web entry's proof is refused where it is checked", async () => {
    const w = await world();
    const target = `/v1/talk-wraps/${WEB_DEVICE}/0/1`;
    expect((await w.backend.send(appWrite(w.backend, w.web.token, WEB_DEVICE, json("PUT", target, wrap(w))))).json).toEqual(WRONG_DEVICE);
    expect(await held(w)).toBe(0);
    expect((await put(w, wrap(w))).json).toEqual({});
    // Any full device the head lists, the laptop too.
    expect((await put(w, wrap(w, { n: 2 }), { n: 2, as: LAPTOP })).json).toEqual({});
    expect((await wrapsOf(w)).json).toEqual({
      wraps: [
        { rotations: 0, n: 1, envelope: wrap(w).envelope },
        { rotations: 0, n: 2, envelope: wrap(w, { n: 2 }).envelope },
      ],
    });
  });

  it("put_talk_wrap_unlisted_target_refused: a device the newest head doesn't list as a web entry is no target, a dropped one included", async () => {
    const w = await world([WEB_DEVICE, OTHER_WEB]);
    // A full device is no web entry; nor is a device no head lists.
    expect((await put(w, wrap(w, { device: LAPTOP }), { device: LAPTOP })).json).toEqual({ error: "unknown_device" });
    expect((await put(w, wrap(w, { device: deviceId(8) }), { device: deviceId(8) })).json).toEqual({ error: "unknown_device" });
    expect((await put(w, wrap(w, { device: OTHER_WEB }), { device: OTHER_WEB })).json).toEqual({});
    // A head that drops the other browser: its wraps go with it, and it can be given none again.
    const dropped = await postHead(w.backend, w.phone.user.token, {
      seq: 1,
      devices: [PHONE, LAPTOP, WEB_DEVICE],
      web: [WEB_DEVICE],
      webUntil: [w.backend.clock.now + 60_000],
      salt: "drop",
    });
    expect(dropped.status, JSON.stringify(dropped.json)).toBe(200);
    expect((await put(w, wrap(w, { device: OTHER_WEB }), { device: OTHER_WEB })).json).toEqual({ error: "unknown_device" });
    expect(await held(w)).toBe(0);
    // The browser still listed is given one as before.
    expect((await put(w, wrap(w))).json).toEqual({});
  });

  it("put_talk_wrap_wrong_context_refused: the wrap is the one its place says, in the order of rule 244", async () => {
    const w = await world();
    const device = new Uint8Array(Buffer.from(WEB_DEVICE, "base64url"));
    const context = { use: "talk-wrap", account: w.phone.account, device, rotations: 0, n: 1 };
    // A count of rotations the stored chain hasn't reached (it holds none), even with a context that fits it.
    expect((await put(w, wrap(w, { rotations: 1 }), { rotations: 1 })).json).toEqual({ error: "invalid_request" });
    // A header that doesn't decode.
    const bad = b64(fakeEnvelope({ kid: new Uint8Array(32), kem: 32, ctx: context, undecodable: "invalid_object" }));
    expect((await put(w, { envelope: bad })).json).toEqual({ error: "invalid_envelope", detail: "invalid_object" });
    // A context that isn't exactly rule 389's: another number, count of rotations, device or account, another use, an extra member.
    for (const other of [
      { ...context, n: 2 },
      { ...context, rotations: 1 },
      { ...context, device: new Uint8Array(16).fill(1) },
      { ...context, account: new Uint8Array(32).fill(1) },
      { ...context, use: "scope-wrap" },
      { ...context, extra: "x" },
    ]) {
      expect((await put(w, wrap(w, { context: other }))).json, JSON.stringify(Object.keys(other))).toEqual({ error: "wrong_context" });
    }
    // The recipient key: not the entry's (another device's key, or its KEM wrong).
    expect((await put(w, wrap(w, { recipient: OTHER_WEB }))).json).toEqual({ error: "wrong_recipient" });
    expect((await put(w, { envelope: b64(fakeEnvelope({ kid: fakeRecipient(WEB_DEVICE).kid, kem: 33, ctx: context })) })).json).toEqual({
      error: "wrong_recipient",
    });
    expect(await held(w)).toBe(0);
  });

  it("put_talk_wrap_replaces: a wrap put again for the same device and numbers replaces the one held", async () => {
    const w = await world();
    expect((await put(w, wrap(w))).json).toEqual({});
    expect((await put(w, wrap(w, { again: true }))).json).toEqual({});
    expect(await held(w)).toBe(1);
    expect((await wrapsOf(w)).json).toEqual({ wraps: [{ rotations: 0, n: 1, envelope: wrap(w, { again: true }).envelope }] });
  });

  it("put_talk_wrap_quota: a 1025th wrap for a device is quota_exceeded, while one that replaces a held wrap is taken", async () => {
    const w = await world();
    // The 1024 a device may hold, numbered 2 and up, stored as the route stores them.
    await w.backend.pool.query(
      "INSERT INTO api.talk_wraps (user_id, device, rotations, n, envelope, at) SELECT $1, $2, 0, n, '\\x01', 0 FROM generate_series(2, $3::int + 1) AS n",
      [w.phone.user.user, Buffer.from(WEB_DEVICE, "base64url"), TALK_WRAPS_PER_DEVICE],
    );
    expect((await put(w, wrap(w))).json).toEqual({ error: "quota_exceeded" });
    expect((await put(w, wrap(w, { n: 2 }), { n: 2 })).json).toEqual({});
    expect(await held(w)).toBe(TALK_WRAPS_PER_DEVICE);
  });
});

describe("get_talk_wraps (rule 244)", () => {
  it("get_talk_wraps_only_by_that_device: a full device's proof reads none, another web device's is refused, each reads its own", async () => {
    const w = await world([WEB_DEVICE, OTHER_WEB]);
    expect((await put(w, wrap(w))).json).toEqual({});
    expect((await put(w, wrap(w, { device: OTHER_WEB }), { device: OTHER_WEB })).json).toEqual({});
    const asPhone = (device: string) => w.backend.send(appWrite(w.backend, w.phone.user.token, PHONE, { method: "GET", target: `/v1/talk-wraps/${device}` }));
    expect((await asPhone(WEB_DEVICE)).json).toEqual({ error: "wrong_device" });
    expect((await asPhone(PHONE)).json).toEqual({ wraps: [] });
    // The web device asks for the other browser's: refused where its proof is checked, by the allow-list (rule 148).
    expect((await w.backend.send(appWrite(w.backend, w.web.token, WEB_DEVICE, { method: "GET", target: `/v1/talk-wraps/${OTHER_WEB}` }))).json).toEqual(
      WRONG_DEVICE,
    );
    // web_proof_on_own_talk_wraps_accepted: and reads its own, which the allow-list names.
    expect((await wrapsOf(w)).json).toEqual({ wraps: [{ rotations: 0, n: 1, envelope: wrap(w).envelope }] });
  });

  it("answers every wrap held, oldest number first, and logs how many and nothing of them", async () => {
    const w = await world();
    for (const n of [3, 1, 2]) {
      expect((await put(w, wrap(w, { n }), { n })).json).toEqual({});
    }
    const from = w.backend.logged.length;
    const answer = (await wrapsOf(w)).json as { wraps: { n: number }[] };
    expect(answer.wraps.map((entry) => entry.n)).toEqual([1, 2, 3]);
    const lines = JSON.stringify(w.backend.logged.slice(from));
    expect(lines).toContain('"wraps":3');
    expect(lines).not.toContain(WEB_DEVICE);
  });
});

describe("delete_talk_wraps (rule 244)", () => {
  it("delete_talk_wraps_by_any_full_device: the phone or the laptop takes a browser's chats back, a web device can't", async () => {
    const w = await world([WEB_DEVICE, OTHER_WEB]);
    for (const n of [1, 2]) {
      expect((await put(w, wrap(w, { n }), { n })).json).toEqual({});
    }
    expect((await put(w, wrap(w, { device: OTHER_WEB }), { device: OTHER_WEB })).json).toEqual({});
    const asWeb = await w.backend.send(appWrite(w.backend, w.web.token, WEB_DEVICE, { method: "DELETE", target: `/v1/talk-wraps/${WEB_DEVICE}` }));
    expect(asWeb.json).toEqual(WRONG_DEVICE);
    expect(await held(w)).toBe(3);
    expect((await takeBack(w, WEB_DEVICE, LAPTOP)).json).toEqual({});
    // The browser learns it from an answer with none; the other browser keeps its own.
    expect((await wrapsOf(w)).json).toEqual({ wraps: [] });
    expect(await held(w)).toBe(1);
    expect((await takeBack(w, OTHER_WEB, PHONE)).json).toEqual({});
    expect(await held(w)).toBe(0);
    // Once more changes nothing.
    expect((await takeBack(w)).json).toEqual({});
  });
});

describe("when talk wraps go (rules 150, 151 and 121)", () => {
  it("retire_deletes_talk_wraps: a retire takes the device's talk wraps with its scope wraps", async () => {
    const w = await world();
    expect((await put(w, wrap(w))).json).toEqual({});
    const retire = json("POST", "/v1/cancels", { cancel: b64(fakeCancel("device", WEB_DEVICE)) });
    expect((await w.backend.send({ ...retire, headers: [bearer(w.phone.user.token)] })).json).toEqual({ device: WEB_DEVICE, recorded: true });
    expect(await held(w)).toBe(0);
    expect((await put(w, wrap(w))).json).toEqual({ error: "unknown_device" });
  });

  it("head_dropping_entry_deletes_talk_wraps: a head that no longer lists the web entry deletes its talk wraps, of every rotation", async () => {
    const w = await world();
    for (const n of [1, 2]) {
      expect((await put(w, wrap(w, { n }), { n })).json).toEqual({});
    }
    // A head that keeps it changes nothing of them.
    const kept = await postHead(w.backend, w.phone.user.token, {
      seq: 1,
      devices: [PHONE, LAPTOP, WEB_DEVICE],
      web: [WEB_DEVICE],
      webUntil: [w.backend.clock.now + 60_000],
      salt: "keep",
    });
    expect(kept.status).toBe(200);
    expect(await held(w)).toBe(2);
    expect((await postHead(w.backend, w.phone.user.token, { seq: 2, devices: [PHONE, LAPTOP], web: [], webUntil: [], salt: "drop" })).status).toBe(200);
    expect(await held(w)).toBe(0);
  });

  it("purge_takes_talk_wraps: the purge takes every talk wrap of the account, and leaves another account's", async () => {
    const backend = await started({ deletionWaitMs: 60_000 });
    const ana = await world([WEB_DEVICE], { backend, name: "dev-a" });
    const ben = await world([WEB_DEVICE], { backend, name: "dev-b" });
    expect((await put(ana, wrap(ana))).json).toEqual({});
    expect((await put(ben, wrap(ben))).json).toEqual({});
    expect((await approverWrite(backend, ana.phone, { method: "POST", target: "/v1/deletion" }, { presence: true })).status).toBe(200);
    backend.clock.now += 60_000;
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    expect(await held(ana)).toBe(0);
    expect(await held(ben)).toBe(1);
  });
});

describe("where no chat is open (rule 244, as rule 236)", () => {
  it.each(["production", "standalone"] as Deployment[])(
    "talk_wraps_closed_on_%s: all three are refused closed, before any check, and nothing is stored",
    async (deployment) => {
      const backend = await started({ deployment });
      // Neither takes a dev sign-in: its people sign in by email.
      const signedIn = await emailSignIn(backend, "ana@example.com");
      const phone = await signedInApprover(backend, signedIn, { devices: [PHONE, LAPTOP, WEB_DEVICE], web: [WEB_DEVICE] });
      const w: World = { backend, phone, web: signedIn };
      expect((await put(w, wrap(w))).json).toEqual(CLOSED);
      // Closed before the device, the numbers and the envelope are looked at.
      expect((await put(w, { envelope: b64(new Uint8Array(4)) }, { device: LAPTOP, rotations: 9 })).json).toEqual(CLOSED);
      const read = await backend.send(appWrite(backend, signedIn.token, PHONE, { method: "GET", target: `/v1/talk-wraps/${WEB_DEVICE}` }));
      expect(read.json).toEqual(CLOSED);
      expect((await takeBack(w)).json).toEqual(CLOSED);
      expect(await rowsOf(backend, "talk_wraps", signedIn.user)).toBe(0);
    },
  );
});
