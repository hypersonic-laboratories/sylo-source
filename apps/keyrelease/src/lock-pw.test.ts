// The Locked folder's password at the key-release Worker (docs/specs/key-release/v1.md, rules 73 to 75), end to end in workerd: a device that holds the lock's secret
// sets a password with a presence-signed statement; a device with none tries it, and the Worker counts every try in its own object before it computes anything.
import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto, type TapeMap } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addressOf } from "./address.ts";
import { foundIn, MINUTE, ok, TEST_BACKEND_URL, TestBackend, TestPerson, watchConsole, workerKeys } from "./test-backend.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const keys = workerKeys(core);
const PASSWORD = "correct horse battery staple";
const WRONG = "wrong horse battery staple!";
const LS = new Uint8Array(32).fill(0x21);
const LOCK = new Uint8Array(16).fill(0x22);
const KID = new Uint8Array(16).fill(0x23);

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface Sent {
  readonly status: number;
  readonly json: Record<string, unknown>;
}

async function call(person: TestPerson, route: string, body: unknown): Promise<Sent> {
  const response = await SELF.fetch(`https://keyrelease.internal/v1/${route}/${person.accountText}`, { method: "POST", body: JSON.stringify(body) });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

const b64 = encodeBase64url;
const sha = async (data: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest("SHA-256", data));
// Argon2id at 64 MiB and three passes is the real cost, so each password is hashed once for the whole file.
const hashes = new Map<string, Uint8Array>();
const SALT = new Uint8Array(16).fill(0x24);
function hashOf(password: string): Uint8Array {
  const found = hashes.get(password);
  if (found !== undefined) {
    return found;
  }
  const made = ok(core.lockPasswordHash({ password, salt: SALT })).h;
  hashes.set(password, made);
  return made;
}

function requestFor(person: TestPerson, h: Uint8Array, lock = LOCK, kid = KID, workerPk = keys.lockPk, at = Date.now()) {
  return ok(core.lockPasswordRequest({ workerPk, account: person.account, lock, kid, h, at }));
}

function statement(
  person: TestPerson,
  op: "set" | "remove",
  seq: number,
  request?: Uint8Array,
  role: "background" | "passcode" = "passcode",
  kid = KID,
): Uint8Array {
  const now = Date.now();
  const members = ok(
    core.lockPwMembers({
      account: person.account,
      bundle: person.chain.last().head,
      device: person.chain.last().devices[0]?.id ?? new Uint8Array(16),
      lock: LOCK,
      kid,
      op,
      seq,
      generation: 1,
      ...(request === undefined ? {} : { request }),
      nbf: now - MINUTE,
      exp: now + 5 * MINUTE,
    }),
  ).members;
  return ok(person.device.sign("lock-pw", members as TapeMap, role)).signed;
}

async function enrol(person: TestPerson, password: string, seq: number): Promise<{ sent: Sent; t?: Uint8Array }> {
  const h = hashOf(password);
  const request = requestFor(person, h);
  const sent = await call(person, "lockpwset", {
    generation: 1,
    lock: b64(LOCK),
    kid: b64(KID),
    statement: b64(statement(person, "set", seq, await sha(request.sealed))),
    request: b64(request.sealed),
  });
  if (sent.status !== 200) {
    return { sent };
  }
  const answer = decodeBase64url(String(sent.json.answer)) ?? new Uint8Array();
  return { sent, t: ok(core.lockPasswordAnswerOpen({ reply: request.reply, account: person.account, lock: LOCK, kid: KID, answer })).t };
}

async function attempt(
  person: TestPerson,
  password: string,
  extra: Record<string, unknown> = {},
  request = requestFor(person, hashOf(password)),
): Promise<Sent & { readonly reply: Uint8Array; readonly sealed: Uint8Array }> {
  const sent = await call(person, "lockpw", { generation: 1, lock: b64(LOCK), kid: b64(KID), request: b64(request.sealed), ...extra });
  return { ...sent, reply: request.reply, sealed: request.sealed };
}

/** A person whose lock has a password: the Worker's row, and the wrap a device kept. */
async function withPassword() {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const made = await enrol(person, PASSWORD, 1);
  expect(made.sent.status).toBe(200);
  const h = hashOf(PASSWORD);
  const wrap = ok(core.lockPasswordWrap({ ls: LS, t: made.t ?? new Uint8Array(), h, account: person.account, lock: LOCK, kid: KID })).wrap;
  return { person, wrap, h, t: made.t ?? new Uint8Array() };
}

/** Makes the Worker's wait for the lock over, as a clock past it would: the object's clock is its own. */
async function endWait(person: TestPerson): Promise<void> {
  const stub = env.PERSON.get(env.PERSON.idFromName(addressOf(person.account)));
  await runInDurableObject(stub, (_object, state) => {
    state.storage.sql.exec("UPDATE lockpw SET wait_until = 0");
  });
}

async function rowOf(person: TestPerson) {
  const stub = env.PERSON.get(env.PERSON.idFromName(addressOf(person.account)));
  return await runInDurableObject(stub, (_object, state) => [...state.storage.sql.exec("SELECT fails, wait_until, off, seq, verifier FROM lockpw")]);
}

describe("pw.online-only", () => {
  it("opens the wrap only with the answer the Worker gives to a right password, and gives it to nobody else", async () => {
    const { person, wrap, h, t } = await withPassword();
    // The password and everything the backend, the object and the Worker's storage hold are not enough: without `t`, no guess opens the wrap.
    const guess = (otherT: Uint8Array) => core.lockPasswordUnwrap({ t: otherT, h, account: person.account, lock: LOCK, kid: KID, wrap });
    expect(guess(new Uint8Array(32)).ok).toBe(false);
    const [stored] = await rowOf(person);
    const verifier = new Uint8Array(stored?.verifier as ArrayBuffer);
    expect(guess(verifier).ok).toBe(false);
    expect(guess(await sha(h)).ok).toBe(false);
    // A Worker with another master secret makes another `t` for the same password, so a copy of the data opens nothing there either.
    const other = SyloCrypto.instantiate(cryptoModule, { environment: "local" }).importKeyRelease(new Uint8Array(32).fill(6));
    const foreign = ok(core.lockPasswordRequest({ workerPk: other.lockPk, account: person.account, lock: LOCK, kid: KID, h, at: Date.now() }));
    const answered = ok(other.lockPwEnrol({ account: person.account, lock: LOCK, kid: KID, request: foreign.sealed }));
    const foreignT = ok(core.lockPasswordAnswerOpen({ reply: foreign.reply, account: person.account, lock: LOCK, kid: KID, answer: answered.answer })).t;
    expect(guess(foreignT).ok).toBe(false);
    expect(Array.from(answered.verifier)).not.toEqual(Array.from(verifier));
    // Right password, right Worker: the lock's secret.
    const sent = await attempt(person, PASSWORD);
    expect(sent.json.outcome).toBe("ok");
    const answer = decodeBase64url(String(sent.json.answer)) ?? new Uint8Array();
    // The answer is the very `t` the set gave, which only this device's one-time key opens.
    expect(ok(core.lockPasswordAnswerOpen({ reply: sent.reply, account: person.account, lock: LOCK, kid: KID, answer })).t).toEqual(t);
    expect(ok(core.lockPasswordUnwrap({ t, h, account: person.account, lock: LOCK, kid: KID, wrap })).ls).toEqual(LS);
  });

  it("answers wrong with the tries left, then waits a minute after the fifth, an hour after the tenth, and turns the password off after the twentieth", async () => {
    const { person } = await withPassword();
    for (let tries = 1; tries <= 4; tries += 1) {
      expect((await attempt(person, WRONG)).json).toMatchObject({ outcome: "wrong", left: 20 - tries });
    }
    const fifth = (await attempt(person, WRONG)).json;
    expect(fifth).toMatchObject({ outcome: "wrong", left: 15, seconds: 60 });
    // The sixth within the minute is not tried at all, not even with the right password, and costs nothing.
    expect((await attempt(person, PASSWORD)).json).toMatchObject({ outcome: "wait" });
    expect((await rowOf(person))[0]?.fails).toBe(5);
    await endWait(person);
    for (let tries = 6; tries <= 9; tries += 1) {
      expect((await attempt(person, WRONG)).json.outcome).toBe("wrong");
      await endWait(person);
    }
    const tenth = (await attempt(person, WRONG)).json;
    expect(tenth).toMatchObject({ outcome: "wrong", left: 10, seconds: 3600 });
    expect((await attempt(person, PASSWORD)).json.outcome).toBe("wait");
    await endWait(person);
    for (let tries = 11; tries <= 19; tries += 1) {
      expect((await attempt(person, WRONG)).json.outcome).toBe("wrong");
      await endWait(person);
    }
    expect((await attempt(person, WRONG)).json).toEqual({ outcome: "off" });
    // Off for good until a device with a check sets it again: even the right password is not tried.
    expect((await attempt(person, PASSWORD)).json).toEqual({ outcome: "off" });
    expect((await call(person, "lockpwstate", { lock: b64(LOCK), kid: b64(KID) })).json).toMatchObject({ set: true, off: true });
    expect((await enrol(person, PASSWORD, 2)).sent.status).toBe(200);
    expect((await attempt(person, PASSWORD)).json.outcome).toBe("ok");
  });

  it("counts parallel tries one after the other, so a burst gets five wrong answers and no more", async () => {
    const { person } = await withPassword();
    const burst = await Promise.all(Array.from({ length: 12 }, () => attempt(person, WRONG)));
    const outcomes = burst.map((sent) => sent.json.outcome);
    expect(outcomes.filter((outcome) => outcome === "wrong")).toHaveLength(5);
    expect(outcomes.filter((outcome) => outcome === "wait")).toHaveLength(7);
    expect((await rowOf(person))[0]?.fails).toBe(5);
  });

  it("counts a try before it works anything out, a request that doesn't open at all excluded, and a right password starts the count again", async () => {
    const { person } = await withPassword();
    const request = requestFor(person, hashOf(PASSWORD), new Uint8Array(16).fill(0x77));
    const strange = await call(person, "lockpw", { generation: 1, lock: b64(LOCK), kid: b64(KID), request: b64(request.sealed) });
    // garbage a relay sends spends no try, however many: it could not turn the password off by sending it
    expect(strange.json.outcome).toBeUndefined();
    expect(strange.status).not.toBe(200);
    for (let tries = 0; tries < 30; tries += 1) {
      await call(person, "lockpw", { generation: 1, lock: b64(LOCK), kid: b64(KID), request: b64(request.sealed) });
    }
    expect((await rowOf(person))[0]?.fails).toBe(0);
    for (let tries = 0; tries < 4; tries += 1) {
      await attempt(person, WRONG);
    }
    expect((await rowOf(person))[0]?.fails).toBe(4);
    expect((await attempt(person, PASSWORD)).json.outcome).toBe("ok");
    expect((await rowOf(person))[0]?.fails).toBe(0);
    for (let tries = 0; tries < 4; tries += 1) {
      expect((await attempt(person, WRONG)).json.outcome).toBe("wrong");
    }
  });

  it("pw.replay: a request is tried once and fresh for five minutes, so one captured from a right try can't start the count over", async () => {
    const { person } = await withPassword();
    const right = await attempt(person, PASSWORD);
    expect(right.json.outcome).toBe("ok");
    for (let tries = 0; tries < 3; tries += 1) {
      expect((await attempt(person, WRONG)).json.outcome).toBe("wrong");
    }
    expect((await rowOf(person))[0]?.fails).toBe(3);
    // The right request sent again (by a relay that kept it) is stale: it neither answers, nor counts, nor resets the three wrong tries.
    const replayed = await call(person, "lockpw", { generation: 1, lock: b64(LOCK), kid: b64(KID), request: b64(right.sealed) });
    expect(replayed.json).toEqual({ outcome: "stale" });
    expect((await rowOf(person))[0]?.fails).toBe(3);
    // A wrong request sent twice is one try, not two.
    const wrong = requestFor(person, hashOf(WRONG));
    expect((await attempt(person, WRONG, {}, wrong)).json.outcome).toBe("wrong");
    expect((await attempt(person, WRONG, {}, wrong)).json.outcome).toBe("stale");
    expect((await rowOf(person))[0]?.fails).toBe(4);
    // A request made more than five minutes from the Worker's clock, either way, is stale: a device whose clock is off is told and spends nothing.
    for (const at of [Date.now() - 6 * MINUTE, Date.now() + 6 * MINUTE]) {
      expect((await attempt(person, PASSWORD, {}, requestFor(person, hashOf(PASSWORD), LOCK, KID, keys.lockPk, at))).json.outcome).toBe("stale");
    }
    expect((await rowOf(person))[0]?.fails).toBe(4);
    expect((await attempt(person, PASSWORD, {}, requestFor(person, hashOf(PASSWORD), LOCK, KID, keys.lockPk, Date.now() - 4 * MINUTE))).json.outcome).toBe(
      "ok",
    );
  });

  it("a right try at the twentieth count answers ok and leaves the password on", async () => {
    const { person } = await withPassword();
    for (let tries = 0; tries < 19; tries += 1) {
      await attempt(person, WRONG);
      await endWait(person);
    }
    expect((await attempt(person, PASSWORD)).json.outcome).toBe("ok");
    expect((await rowOf(person))[0]).toMatchObject({ fails: 0, off: 0 });
    expect((await attempt(person, PASSWORD)).json.outcome).toBe("ok");
  });

  it("answers nothing for a lock that has no password, another key id, or a generation the password wasn't made under", async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    expect((await attempt(person, PASSWORD)).json).toEqual({ outcome: "not_set" });
    expect((await enrol(person, PASSWORD, 1)).sent.status).toBe(200);
    const other = requestFor(person, hashOf(PASSWORD), LOCK, new Uint8Array(16).fill(0x31));
    const strange = await call(person, "lockpw", {
      generation: 1,
      lock: b64(LOCK),
      kid: b64(new Uint8Array(16).fill(0x31)),
      request: b64(other.sealed),
    });
    expect(strange.json).toEqual({ outcome: "not_set" });
    expect((await attempt(person, PASSWORD, { generation: 2 })).status).toBe(400);
    expect((await rowOf(person))[0]?.fails).toBe(0);
  });

  it("keeps a verifier that is neither the hash nor anything a copy of the data can test a guess against", async () => {
    const { person, h } = await withPassword();
    const [row] = await rowOf(person);
    const verifier = new Uint8Array(row?.verifier as ArrayBuffer);
    expect(Array.from(verifier)).not.toEqual(Array.from(await sha(h)));
    expect(Array.from(verifier)).not.toEqual(Array.from(h));
    // Nothing the Worker kept holds `h` or the password in the clear.
    const stub = env.PERSON.get(env.PERSON.idFromName(addressOf(person.account)));
    const dump = await runInDurableObject(stub, (_object, state) => {
      const rows: unknown[] = [];
      for (const table of ["lockpw", "heads", "cancels", "roots", "served", "stamps", "unlogged"]) {
        rows.push(...state.storage.sql.exec(`SELECT * FROM ${table}`));
      }
      return JSON.stringify(rows, (_key, value) => (value instanceof ArrayBuffer ? encodeBase64url(new Uint8Array(value)) : value));
    });
    expect(dump).not.toContain(encodeBase64url(h));
    expect(dump).not.toContain(PASSWORD);
  });
});

describe("what the Worker logs of a lock's password", () => {
  it("is the outcome and the count alone: never the password, its hash, a key, a verifier, a request, a statement or the account", async () => {
    const lines = watchConsole();
    const { person, wrap, h, t } = await withPassword();
    const wrong = await attempt(person, WRONG);
    const right = await attempt(person, PASSWORD);
    expect([wrong.json.outcome, right.json.outcome]).toEqual(["wrong", "ok"]);
    const [row] = await rowOf(person);
    const removal = statement(person, "remove", 2);
    expect((await call(person, "lockpwstate", { lock: b64(LOCK), kid: b64(KID) })).status).toBe(200);
    expect((await call(person, "lockpwset", { generation: 1, lock: b64(LOCK), kid: b64(KID), statement: b64(removal) })).status).toBe(200);
    expect((await call(person, "lockpwset", { generation: 1, lock: b64(LOCK), kid: b64(KID), statement: b64(removal) })).status).toBe(403);

    const written = lines().join("\n");
    const values = {
      account: person.account,
      hash: h,
      "wrong hash": hashOf(WRONG),
      "online key": t,
      "lock's secret": LS,
      lock: LOCK,
      "key id": KID,
      verifier: new Uint8Array(row?.verifier as ArrayBuffer),
      "right request": right.sealed,
      "wrong request": wrong.sealed,
      answer: decodeBase64url(String(right.json.answer)) ?? new Uint8Array(),
      wrap,
      statement: removal,
    };
    expect(Object.entries(values).filter(([, value]) => value.length < 12)).toEqual([]);
    expect(foundIn(written, values)).toEqual([]);
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain(WRONG);
    const outcomes = lines()
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.event === "keyrelease.lock_pw");
    expect(outcomes.map((line) => line.outcome)).toEqual(["set", "wrong", "ok", "removed"]);
    expect([...new Set(outcomes.flatMap((line) => Object.keys(line)))].sort()).toEqual(["event", "fails", "outcome"]);
  });
});

describe("pw.enrol-signed", () => {
  it("takes a set or a removal only from a presence-signed statement numbered as the next, and leaves the verifier unchanged otherwise", async () => {
    const { person } = await withPassword();
    const request = requestFor(person, hashOf(WRONG));
    const hashed = await sha(request.sealed);
    const set = (statementBytes: Uint8Array, sealed = request.sealed, kid = KID) =>
      call(person, "lockpwset", { generation: 1, lock: b64(LOCK), kid: b64(kid), statement: b64(statementBytes), request: b64(sealed) });
    const refused = { status: 403, json: expect.objectContaining({ error: "lock_refused" }) };
    // Unsigned bytes, a background key's signature and another number (a replay of the first set) are each refused.
    expect(await set(new Uint8Array(40).fill(1))).toMatchObject({ status: 403 });
    expect(await set(statement(person, "set", 2, hashed, "background"))).toMatchObject({
      ...refused,
      json: { error: "lock_refused", detail: "wrong_key_role" },
    });
    expect(await set(statement(person, "set", 1, hashed))).toMatchObject({ json: { error: "lock_refused", detail: "wrong_item" } });
    // A statement that names another request is not the one a relay holds: swapping in a request of the attacker's own changes nothing.
    const mine = requestFor(person, hashOf(WRONG));
    expect(await set(statement(person, "set", 2, hashed), mine.sealed)).toMatchObject({ json: { error: "lock_refused", detail: "wrong_item" } });
    // A removal with a request attached, and a statement of another key id, are not statements of this lock.
    expect(await set(statement(person, "remove", 2), request.sealed)).toMatchObject({ status: 403 });
    expect(await set(statement(person, "set", 2, hashed), request.sealed, new Uint8Array(16).fill(0x31))).toMatchObject({ status: 403 });
    // None of that changed what the Worker tests: the old password still opens, the new one doesn't.
    expect((await attempt(person, WRONG)).json.outcome).toBe("wrong");
    await endWait(person);
    expect((await attempt(person, PASSWORD)).json.outcome).toBe("ok");
    expect((await call(person, "lockpwstate", { lock: b64(LOCK), kid: b64(KID) })).json).toMatchObject({ set: true, seq: 2, off: false });
  });

  it("tells a device the number its next statement carries, and a statement signed with it is taken", async () => {
    const { person } = await withPassword();
    const state = async () => (await call(person, "lockpwstate", { lock: b64(LOCK), kid: b64(KID) })).json as { seq: number };
    const first = (await state()).seq;
    expect((await enrol(person, WRONG, first)).sent.status).toBe(200);
    const second = (await state()).seq;
    expect(second).toBe(first + 1);
    expect((await enrol(person, PASSWORD, second)).sent.status).toBe(200);
  });

  it("changes the password with a set, removes it with a signed removal, and never takes a statement twice", async () => {
    const { person } = await withPassword();
    const changed = await enrol(person, WRONG, 2);
    expect(changed.sent.status).toBe(200);
    expect((await attempt(person, WRONG)).json.outcome).toBe("ok");
    expect((await attempt(person, PASSWORD)).json.outcome).toBe("wrong");
    const removal = statement(person, "remove", 3);
    const removed = await call(person, "lockpwset", { generation: 1, lock: b64(LOCK), kid: b64(KID), statement: b64(removal) });
    expect(removed).toEqual({ status: 200, json: {} });
    expect((await attempt(person, WRONG)).json).toEqual({ outcome: "not_set" });
    expect((await call(person, "lockpwstate", { lock: b64(LOCK), kid: b64(KID) })).json).toMatchObject({ set: false, seq: 4 });
    // The same removal again, and the first set again, are replays.
    expect(await call(person, "lockpwset", { generation: 1, lock: b64(LOCK), kid: b64(KID), statement: b64(removal) })).toMatchObject({ status: 403 });
    expect((await enrol(person, PASSWORD, 1)).sent.status).toBe(403);
    expect((await attempt(person, PASSWORD)).json).toEqual({ outcome: "not_set" });
  });

  it("deletes what it keeps of the password when the account is purged", async () => {
    const { person } = await withPassword();
    const purged = await SELF.fetch(`https://keyrelease.internal/v1/purge/${person.accountText}`, { method: "POST" });
    expect(purged.status).toBe(200);
    expect(await rowOf(person)).toEqual([]);
    expect((await attempt(person, PASSWORD)).json).toEqual({ outcome: "not_set" });
  });
});
