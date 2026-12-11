// A root key rotation at the backend (rules 195 to 202, and rules 22, 96 and 140 as 1.52 amends them), against the real backend with the fake
// core's heads: the order of rule 22's checks, the hold, the reserved space, a wrap stored only with the head that names it, the registration's
// move to the kept device and the devices a rotation removes. The fake core says what each head is; the chain's own refusals are the real
// core's, in rotation-core.test.ts. The backend runs no loop mode: lab and the default mode take a head the same way, and nothing here is relaxed in lab.
import { createHash } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { FakeCore, type FakeHead, fakeEnvelope, fakeEnvelopeId, fakeHead, fakeHeadId } from "../test/fake-core.ts";
import { appWrite, deviceId } from "../test/fake-requests.ts";
import { putArkWrap } from "./ark-wraps.ts";
import { HOLD_MS, HOLD_RECHECK_MS, MAX_HEADS, PLAIN_MAX_CHAIN_BYTES, PLAIN_MAX_HEADS, PLAIN_MAX_KEYS, PLAIN_MAX_SCOPES } from "./bundle.ts";
import { ChainCache } from "./chains.ts";

const PHONE = deviceId(1);
const LAPTOP = deviceId(2);
const TABLET = deviceId(3);
const KEPT = deviceId(9);

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const idOf = (head: Uint8Array): string => encodeBase64url(fakeHeadId(head));

function post(backend: TestBackend, user: SignedIn, head: Uint8Array, wrap?: Uint8Array): Promise<RawAnswer> {
  const body = wrap === undefined ? { head: encodeBase64url(head) } : { head: encodeBase64url(head), wrap: encodeBase64url(wrap) };
  return backend.send(json("POST", "/v1/bundle", body, [bearer(user.token)]));
}

interface Started {
  readonly backend: TestBackend;
  readonly user: SignedIn;
  readonly account: Uint8Array;
  /** The stored heads, from the genesis: `next` signs on the last. */
  readonly heads: Uint8Array[];
}

/** A user whose genesis lists a `biometric` key, so its chain has a trusted signer, unless the genesis given says otherwise. */
async function started(genesis: Partial<FakeHead> = {}, wrap?: Uint8Array, core?: FakeCore): Promise<Started> {
  const backend = await startBackend(core === undefined ? {} : { core });
  backends.push(backend);
  const user = await devSignIn(backend);
  const head = fakeHead({ seq: 0, devices: [PHONE, LAPTOP], biometric: true, ...genesis });
  const answer = await post(backend, user, head, wrap);
  if (answer.status !== 200) {
    throw new Error(`the genesis answered ${answer.status} ${JSON.stringify(answer.json)}`);
  }
  return { backend, user, account: fakeHeadId(head), heads: [head] };
}

/** The next head on the stored chain: plain unless `more` says what it is. */
function next(chain: Started, more: Partial<FakeHead> = {}, on = chain.heads.length - 1): Uint8Array {
  const before = chain.heads[on] ?? new Uint8Array();
  return fakeHead({ seq: on + 1, devices: [PHONE, LAPTOP], prev: idOf(before), ...more });
}

/** Posts a head and, when the backend stores it, keeps it as the chain's newest. */
async function store(chain: Started, head: Uint8Array, wrap?: Uint8Array): Promise<RawAnswer> {
  const answer = await post(chain.backend, chain.user, head, wrap);
  if (answer.status === 200) {
    chain.heads.push(head);
  }
  return answer;
}

/** Stores heads as another replica would, straight into the table, each stored at the test's clock. */
async function storeElsewhere(chain: Started, heads: readonly Uint8Array[]): Promise<void> {
  for (const head of heads) {
    await chain.backend.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, $5)", [
      chain.user.user,
      chain.heads.length,
      fakeHeadId(head),
      head,
      chain.backend.clock.now,
    ]);
    chain.heads.push(head);
  }
}

/** A recovery wrap of `account`, in the fake core's form; `salt` makes another wrap of the same account. */
function wrapOf(account: Uint8Array, salt = "", more: { readonly auth?: boolean; readonly method?: string } = {}): Uint8Array {
  const kid = new Uint8Array(createHash("sha256").update(salt).digest());
  return fakeEnvelope({ kid, kem: 32, ctx: { use: "ark-wrap", account, method: more.method ?? "recovery" }, auth: more.auth ?? true });
}

const wrapId = (wrap: Uint8Array): string => encodeBase64url(fakeEnvelopeId(wrap));

async function storedWrap(chain: Started): Promise<string | null> {
  const answer = await chain.backend.send({ method: "GET", target: "/v1/ark-wrap", headers: [bearer(chain.user.token)] });
  return answer.status === 200 ? String(answer.json?.id) : null;
}

function putWrap(chain: Started, wrap: Uint8Array, by = PHONE): Promise<RawAnswer> {
  return chain.backend.send(appWrite(chain.backend, chain.user.token, by, json("PUT", "/v1/ark-wrap", { wrap: encodeBase64url(wrap) })));
}

const HELD = { error: "chain_held" };
const CONFLICT = { error: "head_conflict" };

describe("the hold (rule 199)", () => {
  it("starts when a head with an authority loses to a plain head, refuses plain heads for 5 minutes, and takes one that carries an authority", async () => {
    const chain = await started();
    const rotation = next(chain, { kind: "rotation", devices: [KEPT] });
    expect((await store(chain, next(chain, { salt: "thief" }))).status).toBe(200);
    expect((await post(chain.backend, chain.user, rotation)).json).toEqual(CONFLICT);
    const plain = next(chain, { salt: "thief again" });
    const held = await post(chain.backend, chain.user, plain);
    expect(held.status).toBe(409);
    expect(held.json).toEqual(HELD);
    expect(held.headers["retry-after"]).toBe("300");
    chain.backend.clock.now += 1500;
    expect((await post(chain.backend, chain.user, plain)).headers["retry-after"]).toBe("299");
    // The person's device signs its rotation again on the newest head, and it lands: the plain heads no longer outrun it.
    expect((await store(chain, next(chain, { kind: "rotation", devices: [KEPT] }))).status).toBe(200);
  });

  it("ends 5 minutes after the refusal that started it, by the backend's clock, and another such refusal starts it again", async () => {
    const chain = await started();
    const lost = next(chain, { kind: "trusted", salt: "words" });
    await store(chain, next(chain, { salt: "thief" }));
    expect((await post(chain.backend, chain.user, lost)).json).toEqual(CONFLICT);
    chain.backend.clock.now += HOLD_MS - 1;
    expect((await post(chain.backend, chain.user, next(chain))).json).toEqual(HELD);
    chain.backend.clock.now += 1;
    expect((await store(chain, next(chain, { salt: "after the hold" }))).status).toBe(200);
    // A second loss, to the plain head just stored, holds the chain for 5 minutes from that refusal.
    expect((await post(chain.backend, chain.user, next(chain, { kind: "trusted", salt: "second" }, chain.heads.length - 2))).json).toEqual(CONFLICT);
    chain.backend.clock.now += HOLD_MS - 1;
    expect((await post(chain.backend, chain.user, next(chain))).json).toEqual(HELD);
  });

  it("starts for a head that lost to two plain heads posted for each of its tries", async () => {
    const chain = await started();
    const first = next(chain, { kind: "rotation", devices: [KEPT] });
    await store(chain, next(chain, { salt: "one" }));
    await store(chain, next(chain, { salt: "two" }));
    // Its `prev` is the genesis, and every stored head after the genesis is a plain head of the last 5 minutes.
    expect((await post(chain.backend, chain.user, first)).json).toEqual(CONFLICT);
    expect((await post(chain.backend, chain.user, next(chain))).json).toEqual(HELD);
  });

  it("never starts for a plain head, a device-change statement alone, a forged statement or a head that follows no stored head", async () => {
    const chain = await started();
    const onGenesis = (more: Partial<FakeHead>) => next(chain, more, 0);
    await store(chain, next(chain, { salt: "landed" }));
    const losers = [
      onGenesis({ salt: "plain" }),
      // A device-change statement is no authority, whoever signed it: the fake core calls such a head plain, as the real one does.
      onGenesis({ salt: "change", changeBy: PHONE }),
      onGenesis({ kind: "trusted", refuse: "bad_signature" }),
      fakeHead({ seq: 1, devices: [PHONE], kind: "trusted", prev: encodeBase64url(new Uint8Array(32).fill(5)) }),
      fakeHead({ seq: 1, devices: [PHONE], kind: "trusted" }),
    ];
    for (const head of losers) {
      expect((await post(chain.backend, chain.user, head)).json).toEqual(CONFLICT);
    }
    expect((await store(chain, next(chain, { salt: "still free" }))).status).toBe(200);
  });

  it("never starts once a head with an authority, or a head more than 5 minutes old, stands after the loser's prev", async () => {
    const trusted = await started();
    const replayed = next(trusted, { kind: "trusted", salt: "old try" });
    await store(trusted, next(trusted, { kind: "trusted", salt: "landed" }));
    await store(trusted, next(trusted, { salt: "plain after" }));
    expect((await post(trusted.backend, trusted.user, replayed)).json).toEqual(CONFLICT);
    expect((await store(trusted, next(trusted, { salt: "free" }))).status).toBe(200);

    const aged = await started();
    const late = next(aged, { kind: "rotation", devices: [KEPT] });
    await store(aged, next(aged, { salt: "plain" }));
    aged.backend.clock.now += HOLD_MS + 1;
    expect((await post(aged.backend, aged.user, late)).json).toEqual(CONFLICT);
    expect((await store(aged, next(aged, { salt: "free" }))).status).toBe(200);
  });

  it("never starts on a chain whose trusted set is empty, and a head posted again byte for byte starts nothing", async () => {
    const bare = await started({ biometric: false });
    const lost = next(bare, { kind: "trusted" });
    await store(bare, next(bare, { salt: "plain" }));
    expect((await post(bare.backend, bare.user, lost)).json).toEqual(CONFLICT);
    expect((await store(bare, next(bare, { salt: "free" }))).status).toBe(200);

    const chain = await started();
    const landed = next(chain, { kind: "trusted" });
    await store(chain, landed);
    await store(chain, next(chain, { salt: "plain" }));
    expect((await post(chain.backend, chain.user, landed)).json).toEqual({ seq: 1, id: idOf(landed) });
    expect((await store(chain, next(chain, { salt: "free" }))).status).toBe(200);
  });

  it("tells no head with a bad statement of the hold: it is refused with the statement's code first", async () => {
    const chain = await started();
    const lost = next(chain, { kind: "rotation", devices: [KEPT] });
    await store(chain, next(chain, { salt: "thief" }));
    expect((await post(chain.backend, chain.user, lost)).json).toEqual(CONFLICT);
    const forged = next(chain, { kind: "trusted", refuse: "bad_signature" });
    expect((await post(chain.backend, chain.user, forged)).json).toEqual({ error: "bundle_refused", detail: "bad_signature" });
    const unknown = next(chain, { signers: true, refuse: "unknown_key" });
    expect((await post(chain.backend, chain.user, unknown)).json).toEqual({ error: "bundle_refused", detail: "unknown_key" });
    // A head that carries no statement is a plain head at best: it is told of the hold before the chain is asked about it.
    expect((await post(chain.backend, chain.user, next(chain, { refuse: "bad_signature" }))).json).toEqual(HELD);
    // A hold changes nothing else: a refused plain head leaves the chain as it was, and a head with an authority still lands.
    expect((await store(chain, next(chain, { kind: "trusted" }))).status).toBe(200);
  });
});

describe("what a refused head costs", () => {
  it("leaves the held chain as it was for a plain head refused for the hold, the wrap or the caps: none is opened again", async () => {
    const core = new FakeCore();
    const chain = await started({}, undefined, core);
    await store(chain, next(chain, { salt: "thief" }));
    const opened = core.headsOpened;
    expect((await post(chain.backend, chain.user, next(chain, { kind: "trusted", salt: "lost" }, 0))).json).toEqual(CONFLICT);
    // The one prefix the hold's check verifies.
    expect(core.headsOpened).toBe(opened + 1);
    for (let again = 0; again < 20; again++) {
      expect((await post(chain.backend, chain.user, next(chain, { salt: `plain ${again}` }))).json).toEqual(HELD);
      expect((await post(chain.backend, chain.user, next(chain, { salt: `wrap ${again}` }), wrapOf(chain.account))).json).toEqual(HELD);
    }
    chain.backend.clock.now += HOLD_MS;
    for (let again = 0; again < 20; again++) {
      expect((await post(chain.backend, chain.user, next(chain, { salt: `wrap ${again}` }), wrapOf(chain.account))).json).toEqual({ error: "wrap_mismatch" });
      const sixteen = Array.from({ length: 16 }, (_, index) => deviceId(index + 1));
      expect((await post(chain.backend, chain.user, next(chain, { devices: sixteen, salt: `cap ${again}` }))).json).toEqual({ error: "quota_exceeded" });
    }
    expect(core.headsOpened).toBe(opened + 1);
    expect((await store(chain, next(chain, { salt: "after" }))).status).toBe(200);
    expect(core.headsOpened).toBe(opened + 1);
  });

  it("verifies one losing head for the hold, starts it again for the same head unchecked, and makes a session whose head failed wait", async () => {
    const core = new FakeCore();
    const chain = await started({}, undefined, core);
    const other = await devSignIn(chain.backend);
    await store(chain, next(chain, { salt: "thief" }));
    const lost = next(chain, { kind: "rotation", devices: [KEPT] }, 0);
    const forged = (salt: string) => next(chain, { kind: "trusted", refuse: "bad_signature", salt }, 0);
    const opened = core.headsOpened;
    // The other session's forged head is verified once, and fails; its next ones are not looked at for 30 seconds.
    for (const salt of ["a", "b", "c"]) {
      expect((await post(chain.backend, other, forged(salt))).json).toEqual(CONFLICT);
    }
    expect(core.headsOpened).toBe(opened + 1);
    // Once its wait is over, that session's next head is checked again.
    chain.backend.clock.now += HOLD_RECHECK_MS;
    expect((await post(chain.backend, other, forged("d"))).json).toEqual(CONFLICT);
    expect((await post(chain.backend, other, forged("e"))).json).toEqual(CONFLICT);
    expect(core.headsOpened).toBe(opened + 2);
    // The person's own session is not held back by it: its head is verified, and the hold starts.
    expect((await post(chain.backend, chain.user, lost)).json).toEqual(CONFLICT);
    expect(core.headsOpened).toBe(opened + 3);
    expect((await post(chain.backend, chain.user, next(chain))).json).toEqual(HELD);
    // The same head again, from any session, starts the 5 minutes again with no second check.
    chain.backend.clock.now += HOLD_MS - HOLD_RECHECK_MS - 1;
    expect((await post(chain.backend, other, lost)).json).toEqual(CONFLICT);
    expect(core.headsOpened).toBe(opened + 3);
    chain.backend.clock.now += HOLD_MS - 1;
    expect((await post(chain.backend, chain.user, next(chain))).json).toEqual(HELD);
  });
});

describe("the order of rule 22's checks from 1.52", () => {
  it("answers a stored head again, then a conflict, then the chain's refusal, then the wrap named without recovery, the hold, the wrap and the caps", async () => {
    const chain = await started();
    const wrap = wrapOf(chain.account);
    // Step 5 before all that follow: a head the chain refuses, which also names a wrap and comes with a wrong one.
    const refused = next(chain, { refuse: "statement_missing", wrap: wrapId(wrap) });
    expect((await post(chain.backend, chain.user, refused, wrapOf(chain.account, "other"))).json).toEqual({
      error: "bundle_refused",
      detail: "statement_missing",
    });
    // A wrap named without committing `recovery`, on a chain with a trusted signer and no committed key: before the hold and the wrap's checks.
    const lost = next(chain, { kind: "trusted", salt: "lost" });
    await store(chain, next(chain, { salt: "thief" }));
    expect((await post(chain.backend, chain.user, lost)).json).toEqual(CONFLICT);
    const naming = next(chain, { wrap: wrapId(wrap) });
    expect((await post(chain.backend, chain.user, naming, wrapOf(chain.account, "other"))).json).toEqual({
      error: "bundle_refused",
      detail: "statement_missing",
    });
    // The hold before the wrap's checks: a plain head with a wrap its head doesn't name is told of the hold.
    expect((await post(chain.backend, chain.user, next(chain), wrap)).json).toEqual(HELD);
    // The wrap's checks before the caps: a trusted head that commits `recovery` with a wrap of another id.
    const committing = next(chain, { kind: "trusted", recovery: true, wrap: wrapId(wrap) });
    expect((await post(chain.backend, chain.user, committing, wrapOf(chain.account, "other"))).json).toEqual({ error: "wrap_mismatch" });
    expect((await store(chain, committing, wrap)).status).toBe(200);
    expect(await storedWrap(chain)).toBe(wrapId(wrap));
  });

  it("refuses a head past its place with chain_broken, and a web entry too far ahead before the chain is checked", async () => {
    const chain = await started();
    expect((await post(chain.backend, chain.user, fakeHead({ seq: 2, devices: [PHONE] }))).json).toEqual({ error: "bundle_refused", detail: "chain_broken" });
    const ahead = next(chain, { refuse: "bad_signature", webUntil: [chain.backend.clock.now + 40 * 86_400_000] });
    expect((await post(chain.backend, chain.user, ahead)).json).toEqual({ error: "bundle_refused", detail: "wrong_until" });
  });
});

describe("a wrap comes with the head that names it (rules 96 and 196)", () => {
  it("keeps 1.51's ways while no key is committed: a put replaces the wrap, and a head may name a wrap the request doesn't carry", async () => {
    const chain = await started({ biometric: false });
    const wrap = wrapOf(chain.account);
    expect((await putWrap(chain, wrap)).json).toEqual({ id: wrapId(wrap), at: chain.backend.clock.now });
    expect((await store(chain, next(chain, { wrap: wrapId(wrap) }))).status).toBe(200);
    const other = wrapOf(chain.account, "new words");
    expect((await putWrap(chain, other)).status).toBe(200);
    expect(await storedWrap(chain)).toBe(wrapId(other));
    // A head stored with its wrap replaces the stored one, in the same request.
    const third = wrapOf(chain.account, "third");
    expect((await store(chain, next(chain, { wrap: wrapId(third) }), third)).status).toBe(200);
    expect(await storedWrap(chain)).toBe(wrapId(third));
  });

  it("stores put_ark_wrap's wrap for an account with no stored chain as it did before, and nothing beside a chain the core refuses", async () => {
    const core = new FakeCore();
    const chain = await started({ biometric: false }, undefined, core);
    const account = new Uint8Array(chain.account);
    // The handler itself, past the proof's check, which needs a chain of its own: an account whose heads are gone has none.
    const handler = putArkWrap(chain.backend.pool, core, new ChainCache(core));
    const put = (wrap: Uint8Array) =>
      handler({ user: { id: chain.user.user, account }, body: { wrap }, now: chain.backend.clock.now } as unknown as Parameters<typeof handler>[0]);
    const head = chain.heads[0] ?? new Uint8Array();
    await chain.backend.pool.query("DELETE FROM api.bundle_heads WHERE user_id = $1", [chain.user.user]);
    const first = wrapOf(chain.account);
    expect(await put(first)).toMatchObject({ status: 200, body: { id: wrapId(first) } });
    const second = wrapOf(chain.account, "new words");
    expect(await put(second)).toMatchObject({ status: 200, body: { id: wrapId(second) } });
    expect(await storedWrap(chain)).toBe(wrapId(second));
    // A stored chain the core refuses is no missing chain: whether it commits a key can't be read, so the wrap is not replaced.
    const refused = fakeHead({ seq: 1, devices: [PHONE], refuse: "bad_signature" });
    for (const [seq, stored] of [head, refused].entries()) {
      await chain.backend.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, 0)", [
        chain.user.user,
        seq,
        fakeHeadId(stored),
        stored,
      ]);
    }
    await expect(put(wrapOf(chain.account, "swap"))).rejects.toThrow();
    expect(await storedWrap(chain)).toBe(wrapId(second));
  });

  it("refuses a wrap the head doesn't name, one whose head names none, and one of another id", async () => {
    const chain = await started({ biometric: false });
    const wrap = wrapOf(chain.account);
    expect((await post(chain.backend, chain.user, next(chain), wrap)).json).toEqual({ error: "wrap_mismatch" });
    expect((await post(chain.backend, chain.user, next(chain, { wrap: wrapId(wrap) }), wrapOf(chain.account, "other"))).json).toEqual({
      error: "wrap_mismatch",
    });
    expect((await store(chain, next(chain, { wrap: wrapId(wrap) }), wrap)).status).toBe(200);
    // The next head names the same wrap: it names no other, so a wrap sent with it is refused, even the one it names.
    expect((await post(chain.backend, chain.user, next(chain, { wrap: wrapId(wrap) }), wrap)).json).toEqual({ error: "wrap_mismatch" });
    expect(await storedWrap(chain)).toBe(wrapId(wrap));
  });

  it("checks a wrap as put_ark_wrap does, with its codes, before its id", async () => {
    const chain = await started({ biometric: false });
    const named = wrapId(wrapOf(chain.account));
    const head = next(chain, { wrap: named });
    const notEnvelope = fakeEnvelope({ kid: new Uint8Array(32), kem: 32, ctx: {}, undecodable: "invalid_object" });
    expect((await post(chain.backend, chain.user, head, notEnvelope)).json).toEqual({ error: "invalid_envelope", detail: "invalid_object" });
    const elsewhere = wrapOf(new Uint8Array(32).fill(4));
    expect((await post(chain.backend, chain.user, head, elsewhere)).json).toEqual({ error: "wrong_context" });
    expect((await post(chain.backend, chain.user, head, wrapOf(chain.account, "", { method: "base" }))).json).toEqual({ error: "wrong_context" });
    expect((await post(chain.backend, chain.user, head, wrapOf(chain.account, "", { auth: false }))).json).toEqual({ error: "not_authenticated" });
    expect(await storedWrap(chain)).toBeNull();
  });

  it("takes the first recovery head only with its wrap's bytes, even when the head before names the same id", async () => {
    const chain = await started();
    const wrap = wrapOf(chain.account);
    // An account from before this version: a wrap no head names, put freely, then swapped by whoever holds a listed device.
    await putWrap(chain, wrap);
    const first = next(chain, { kind: "trusted", recovery: true, wrap: wrapId(wrap) });
    expect((await post(chain.backend, chain.user, first)).json).toEqual({ error: "wrap_mismatch" });
    expect((await store(chain, first, wrap)).status).toBe(200);
    expect(await storedWrap(chain)).toBe(wrapId(wrap));

    const named = await started({ biometric: false });
    const kept = wrapOf(named.account);
    await store(named, next(named, { wrap: wrapId(kept) }), kept);
    await putWrap(named, wrapOf(named.account, "swapped"));
    const committing = next(named, { kind: "trusted", recovery: true, wrap: wrapId(kept) });
    expect((await post(named.backend, named.user, committing)).json).toEqual({ error: "wrap_mismatch" });
    expect((await store(named, committing, kept)).status).toBe(200);
    expect(await storedWrap(named)).toBe(wrapId(kept));
  });

  it("from the first recovery head on, stores a wrap only with the head that names it, and put_ark_wrap stores none", async () => {
    const chain = await started({ recovery: true });
    const own = wrapOf(chain.account);
    // No wrap yet: a put of a new one is refused, after its own checks.
    expect((await putWrap(chain, own)).json).toEqual({ error: "wrap_mismatch" });
    expect((await putWrap(chain, wrapOf(chain.account, "", { auth: false }))).json).toEqual({ error: "not_authenticated" });
    // A head that names another wrap, and names one, without it.
    const naming = next(chain, { kind: "trusted", wrap: wrapId(own) });
    expect((await post(chain.backend, chain.user, naming)).json).toEqual({ error: "wrap_mismatch" });
    expect((await store(chain, naming, own)).status).toBe(200);
    // The stored wrap again is answered as before; any other is refused.
    expect((await putWrap(chain, own)).json).toEqual({ id: wrapId(own), at: chain.backend.clock.now });
    expect((await putWrap(chain, wrapOf(chain.account, "swap"))).json).toEqual({ error: "wrap_mismatch" });
    expect(await storedWrap(chain)).toBe(wrapId(own));
    // New words: the old wrap is deleted only as the head that names the new one is stored.
    const fresh = wrapOf(chain.account, "new words");
    expect((await store(chain, next(chain, { kind: "trusted", wrap: wrapId(fresh) }), fresh)).status).toBe(200);
    expect(await storedWrap(chain)).toBe(wrapId(fresh));
    // A head that names no wrap where the newest names one deletes the stored wrap.
    expect((await store(chain, next(chain, { kind: "trusted" }))).status).toBe(200);
    expect(await storedWrap(chain)).toBeNull();
  });

  it("takes a genesis that commits recovery only with the wrap it names, and stores both", async () => {
    const backend = await startBackend();
    backends.push(backend);
    const user = await devSignIn(backend);
    const bare = fakeHead({ seq: 0, devices: [PHONE], biometric: true, recovery: true, salt: "probe" });
    const account = fakeHeadId(bare);
    const wrap = wrapOf(account);
    // The fake's account id is the genesis's id, which a head that names its own wrap can't hold: the context is checked against it as posted.
    const genesis = fakeHead({ seq: 0, devices: [PHONE], biometric: true, recovery: true, wrap: wrapId(wrap) });
    expect((await post(backend, user, genesis)).json).toEqual({ error: "wrap_mismatch" });
    expect((await post(backend, user, genesis, wrap)).json).toEqual({ error: "wrong_context" });
    expect((await post(backend, user, bare)).json).toEqual({ seq: 0, id: idOf(bare) });
  });

  it("refuses a head that names another wrap without committing recovery, on a chain with a trusted signer and no committed key", async () => {
    const chain = await started();
    const wrap = wrapOf(chain.account);
    const missing = { error: "bundle_refused", detail: "statement_missing" };
    expect((await post(chain.backend, chain.user, next(chain, { wrap: wrapId(wrap) }), wrap)).json).toEqual(missing);
    expect((await post(chain.backend, chain.user, next(chain, { kind: "trusted", wrap: wrapId(wrap) }), wrap)).json).toEqual(missing);
    // A head that carries `recovery` is never refused here.
    expect((await store(chain, next(chain, { kind: "trusted", recovery: true, wrap: wrapId(wrap) }), wrap)).status).toBe(200);
  });

  it("deletes a stored wrap that a rotation head doesn't name, and keeps the one it names", async () => {
    const chain = await started();
    await putWrap(chain, wrapOf(chain.account, "old root key"));
    expect((await store(chain, next(chain, { kind: "rotation", devices: [KEPT] }))).status).toBe(200);
    expect(await storedWrap(chain)).toBeNull();

    const words = await started();
    await putWrap(words, wrapOf(words.account, "old root key"));
    const fresh = wrapOf(words.account, "new root key");
    const rotation = next(words, { kind: "rotation", devices: [KEPT], recovery: true, wrap: wrapId(fresh) });
    expect((await post(words.backend, words.user, rotation)).json).toEqual({ error: "wrap_mismatch" });
    expect(await storedWrap(words)).toBe(wrapId(wrapOf(words.account, "old root key")));
    expect((await store(words, rotation, fresh)).status).toBe(200);
    expect(await storedWrap(words)).toBe(wrapId(fresh));
  });
});

describe("the reserved space (rule 200)", () => {
  it(`keeps the last 40 of ${MAX_HEADS} heads for a head with an authority, and counts again from a rotation head`, async () => {
    const chain = await started();
    await storeElsewhere(
      chain,
      Array.from({ length: PLAIN_MAX_HEADS - 2 }, (_, index) => fakeHead({ seq: index + 1, devices: [PHONE, LAPTOP] })),
    );
    // The 960th head is plain; the 961st only with an authority.
    expect((await store(chain, next(chain, { salt: "960th" }))).status).toBe(200);
    expect(chain.heads).toHaveLength(PLAIN_MAX_HEADS);
    expect((await post(chain.backend, chain.user, next(chain))).json).toEqual({ error: "quota_exceeded" });
    expect((await store(chain, next(chain, { kind: "trusted" }))).status).toBe(200);
    await storeElsewhere(
      chain,
      Array.from({ length: MAX_HEADS - chain.heads.length }, (_, index) =>
        fakeHead({ seq: PLAIN_MAX_HEADS + 1 + index, devices: [PHONE, LAPTOP], kind: "trusted" }),
      ),
    );
    expect(chain.heads).toHaveLength(MAX_HEADS);
    expect((await post(chain.backend, chain.user, next(chain, { kind: "trusted" }))).json).toEqual({ error: "quota_exceeded" });
    // A rotation head starts its own count, so no cap refuses it, and plain heads have room again after it.
    expect((await store(chain, next(chain, { kind: "rotation", devices: [KEPT], biometric: true }))).status).toBe(200);
    expect((await store(chain, next(chain, { devices: [KEPT] }))).status).toBe(200);
  });

  it("keeps the last MiB of the chain's bytes for a head with an authority", async () => {
    for (const over of [0, 1]) {
      const chain = await started({ salt: `bytes ${over}` });
      await storeElsewhere(
        chain,
        [1, 2, 3, 4, 5, 6, 7].map((seq) => fakeHead({ seq, devices: [PHONE, LAPTOP], pad: 2_090_000 })),
      );
      const stored = chain.heads.reduce((sum, head) => sum + head.length, 0);
      const base = next(chain).length;
      const last = next(chain, { pad: PLAIN_MAX_CHAIN_BYTES - stored - base + over });
      expect(stored + last.length).toBe(PLAIN_MAX_CHAIN_BYTES + over);
      const answer = await post(chain.backend, chain.user, last);
      expect(answer.json).toEqual(over === 0 ? { seq: 8, id: idOf(last) } : { error: "quota_exceeded" });
      if (over === 1) {
        const trusted = next(chain, { kind: "trusted", pad: PLAIN_MAX_CHAIN_BYTES - stored - base });
        expect((await post(chain.backend, chain.user, trusted)).status).toBe(200);
      }
    }
  });

  it("keeps the 16th device place: a pairing without a trust statement is refused it, and one with an authority takes it", async () => {
    const fifteen = Array.from({ length: 15 }, (_, index) => deviceId(index + 1));
    const sixteen = [...fifteen, deviceId(16)];
    const chain = await started({ devices: fifteen });
    expect((await post(chain.backend, chain.user, next(chain, { devices: sixteen, changeBy: PHONE }))).json).toEqual({ error: "quota_exceeded" });
    expect((await store(chain, next(chain, { devices: sixteen, kind: "trusted", changeBy: PHONE }))).status).toBe(200);
    // A plain head that lists 16 where the head before lists 16 too takes no place.
    expect((await store(chain, next(chain, { devices: sixteen, salt: "epochs" }))).status).toBe(200);
  });

  it("keeps the last 16 of 256 known keys and of 256 scopes", async () => {
    const keys = (count: number) => Array.from({ length: count }, (_, index) => `key-${index}`);
    const byKeys = await started({ keys: keys(2) });
    expect((await store(byKeys, next(byKeys, { keys: keys(PLAIN_MAX_KEYS) }))).status).toBe(200);
    expect((await post(byKeys.backend, byKeys.user, next(byKeys, { keys: ["key-new"] }))).json).toEqual({ error: "quota_exceeded" });
    // A key an earlier head listed counts once.
    expect((await store(byKeys, next(byKeys, { keys: keys(3), salt: "known" }))).status).toBe(200);
    expect((await store(byKeys, next(byKeys, { keys: ["key-new"], kind: "trusted" }))).status).toBe(200);

    const scopes = (count: number) => Array.from({ length: count }, (_, index) => ({ scope: `routine:${String(index).padStart(22, "0")}`, epoch: 1 }));
    const byScopes = await started({ epochs: scopes(1) });
    expect((await store(byScopes, next(byScopes, { epochs: scopes(PLAIN_MAX_SCOPES) }))).status).toBe(200);
    const more = next(byScopes, { epochs: scopes(PLAIN_MAX_SCOPES + 1) });
    expect((await post(byScopes.backend, byScopes.user, more)).json).toEqual({ error: "quota_exceeded" });
    expect((await store(byScopes, next(byScopes, { epochs: scopes(PLAIN_MAX_SCOPES + 1), kind: "trusted" }))).status).toBe(200);
  });

  it("applies none of it on a chain whose trusted set is empty: its caps are as they were", async () => {
    const chain = await started({ biometric: false });
    await storeElsewhere(
      chain,
      Array.from({ length: PLAIN_MAX_HEADS }, (_, index) => fakeHead({ seq: index + 1, devices: [PHONE, LAPTOP] })),
    );
    expect((await store(chain, next(chain, { salt: "962nd" }))).status).toBe(200);
    const wrap = wrapOf(chain.account);
    expect((await store(chain, next(chain, { wrap: wrapId(wrap) }), wrap)).status).toBe(200);
  });
});

describe("the registration moves to the kept device, and the devices a rotation removes (rules 197, 198 and 140)", () => {
  function register(backend: TestBackend, user: SignedIn, device: string, body: Record<string, unknown>) {
    return backend.send(appWrite(backend, user.token, device, json("PUT", `/v1/devices/${device}`, body)));
  }

  function list(backend: TestBackend, user: SignedIn) {
    return backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(user.token)] });
  }

  it("moves the posting session's registration to the kept device's id on the first store, with its platform, core and push token, and that session alone", async () => {
    const chain = await started();
    const { backend, user } = chain;
    const at = backend.clock.now;
    const laptop = await devSignIn(backend);
    expect((await register(backend, user, PHONE, { platform: "ios", core: 2 })).status).toBe(200);
    expect((await register(backend, laptop, LAPTOP, { platform: "macos" })).status).toBe(200);
    const pushed = await backend.send(appWrite(backend, user.token, PHONE, json("PUT", `/v1/devices/${PHONE}/push`, { service: "fcm", token: "phone-token" })));
    expect(pushed.status).toBe(200);
    // A second session bound to the phone's registration: it is not the one that posts the rotation.
    const second = await devSignIn(backend);
    expect((await register(backend, second, PHONE, { platform: "ios", core: 2 })).status).toBe(200);

    backend.clock.now += 5000;
    const rotation = next(chain, { kind: "rotation", devices: [KEPT] });
    expect((await store(chain, rotation)).status).toBe(200);

    const hour = backend.clock.now - (backend.clock.now % 3_600_000);
    expect((await list(backend, user)).json).toEqual({ devices: [{ device: KEPT, platform: "ios", at, listed: true, seen: hour, core: 2 }], logins: [] });
    const { rows } = await backend.pool.query("SELECT device, push_token FROM api.devices WHERE user_id = $1", [user.user]);
    expect(rows).toEqual([{ device: Buffer.from(KEPT, "base64url"), push_token: "phone-token" }]);
    // The rotating device stays signed in under its new id, and registers itself again under it.
    expect((await backend.send(json("POST", "/auth/token", { session: user.session }))).status).toBe(200);
    expect((await register(backend, user, KEPT, { platform: "ios", core: 2 })).json).toEqual({ device: KEPT, platform: "ios", at, core: 2 });
    expect((await register(backend, user, PHONE, { platform: "ios" })).json).toEqual({ error: "proof_refused", detail: "unknown_key" });
    // The other session bound to the phone's earlier id ends with that id, as every other device's do.
    expect((await list(backend, second)).json).toEqual({ error: "unauthenticated" });
    expect((await list(backend, laptop)).json).toEqual({ error: "unauthenticated" });
    expect((await backend.send(json("POST", "/auth/token", { session: laptop.session }))).json).toEqual({ error: "unauthenticated" });
    const sessions = await backend.pool.query("SELECT device FROM api.sessions WHERE user_id = $1 AND revoked IS NULL", [user.user]);
    expect(sessions.rows).toEqual([{ device: Buffer.from(KEPT, "base64url") }]);
  });

  it("ends the session of whoever swapped keys into the person's entry and registered under it: the rotation doesn't carry it over", async () => {
    const chain = await started();
    const { backend, user } = chain;
    await register(backend, user, PHONE, { platform: "ios" });
    // Whoever holds the old root key rewrites the phone's entry with keys of his own in a plain head, signs in fresh, and registers as the
    // phone: the fake core's proof is by a device id, so his proof is the phone's as the head now lists it.
    expect((await store(chain, next(chain, { salt: "keys swapped", keys: ["thief-key"] }))).status).toBe(200);
    const thief = await devSignIn(backend);
    expect((await register(backend, thief, PHONE, { platform: "android" })).status).toBe(200);
    expect((await list(backend, thief)).status).toBe(200);
    // The person rotates from the phone.
    expect((await store(chain, next(chain, { kind: "rotation", devices: [KEPT] }))).status).toBe(200);
    expect((await list(backend, thief)).json).toEqual({ error: "unauthenticated" });
    expect((await backend.send(json("POST", "/auth/token", { session: thief.session }))).json).toEqual({ error: "unauthenticated" });
    expect((await list(backend, user)).status).toBe(200);
    const { rows } = await backend.pool.query("SELECT device, revoked IS NULL AS live FROM api.sessions WHERE user_id = $1 ORDER BY live", [user.user]);
    expect(rows).toEqual([
      { device: Buffer.from(PHONE, "base64url"), live: false },
      { device: Buffer.from(KEPT, "base64url"), live: true },
    ]);
  });

  it("moves nothing when the same rotation head is posted again, whoever posts it", async () => {
    const chain = await started({ devices: [PHONE, LAPTOP, TABLET] });
    const { backend, user } = chain;
    const tablet = await devSignIn(backend);
    await register(backend, user, PHONE, { platform: "ios" });
    await register(backend, tablet, TABLET, { platform: "android" });
    const rotation = next(chain, { kind: "rotation", devices: [KEPT] });
    expect((await store(chain, rotation)).status).toBe(200);
    // The removed tablet's session is ended, so its replay is refused before any head is read; the kept device's replay is answered again.
    expect((await post(backend, tablet, rotation)).json).toEqual({ error: "unauthenticated" });
    const late = await devSignIn(backend);
    expect((await post(backend, late, rotation)).json).toEqual({ seq: 1, id: idOf(rotation) });
    expect((await post(backend, user, rotation)).json).toEqual({ seq: 1, id: idOf(rotation) });
    const { rows } = await backend.pool.query("SELECT device, platform FROM api.devices WHERE user_id = $1", [user.user]);
    expect(rows).toEqual([{ device: Buffer.from(KEPT, "base64url"), platform: "ios" }]);
    expect((await list(backend, user)).status).toBe(200);
  });

  it("moves nothing for a session with no registration, which registers itself afterwards, and still removes every device the head before listed", async () => {
    const chain = await started();
    const { backend, user } = chain;
    const phone = await devSignIn(backend);
    await register(backend, phone, PHONE, { platform: "ios" });
    // A device that joined by the words: signed in, listed by no head, with no registration.
    const rotation = next(chain, { kind: "rotation", devices: [KEPT] });
    expect((await store(chain, rotation)).status).toBe(200);
    expect((await list(backend, user)).json).toEqual({ devices: [], logins: [] });
    expect((await list(backend, phone)).json).toEqual({ error: "unauthenticated" });
    const at = backend.clock.now;
    expect((await register(backend, user, KEPT, { platform: "android" })).json).toEqual({ device: KEPT, platform: "android", at });
    // A plain head by the kept device goes on as before.
    expect((await store(chain, next(chain, { devices: [KEPT] }))).status).toBe(200);
  });

  it("ends the logins a removed device signed as removed, the kept device's own among them", async () => {
    const chain = await started();
    const { backend, user } = chain;
    await register(backend, user, PHONE, { platform: "ios" });
    const now = backend.clock.now;
    for (const [grant, by] of [
      [new Uint8Array(32).fill(1), PHONE],
      [new Uint8Array(32).fill(2), LAPTOP],
    ] as const) {
      await backend.pool.query("INSERT INTO api.logins (user_id, grant_id, by_device, at, exp) VALUES ($1, $2, $3, $4, $5)", [
        user.user,
        grant,
        Buffer.from(by, "base64url"),
        now,
        now + 86_400_000,
      ]);
    }
    backend.clock.now += 1000;
    expect((await store(chain, next(chain, { kind: "rotation", devices: [KEPT] }))).status).toBe(200);
    const { rows } = await backend.pool.query("SELECT end_reason, ended FROM api.logins WHERE user_id = $1 ORDER BY grant_id", [user.user]);
    expect(rows).toEqual([
      { end_reason: "removed", ended: backend.clock.now },
      { end_reason: "removed", ended: backend.clock.now },
    ]);
  });
});
