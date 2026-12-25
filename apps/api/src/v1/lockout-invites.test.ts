// A lock-out ends the account's open invites (backend API rules 198 and 234, from change `lockout-ends-invites`; the people spec 1.15, rules
// 16, 18 and 51), against the real backend and its real Postgres, with the fake core's heads, line statements and proofs. A rotation head
// cancels every invite of the account that is neither used, cancelled nor past `expires`, in the transaction that stores it, as
// `delete_invite` cancels one, so a look and a redemption refuse it with the one `invite_invalid` and the same reads. A used invite and its
// rows stay. A head that carries `!rotate` holds those invite rows before the user's row, in rule 234's order, so a rotation and a redemption
// never wait in a circle: each test that races them holds a row in a transaction of its own to fix the interleaving, and the database's own
// locks decide the rest. Nothing undoes the cancel. A reset's cancel (crypto objects rule 342) is an object's, at the edge: the backend takes
// no head that undoes a rotation (rule 195). Nothing here reads the loop mode: lab is the same. Every account is a fake head's id: no real
// person's.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bearer, devSignIn, json, type RawAnswer, startBackend, type TestBackend } from "../test/backend.ts";
import { FAKE_SCOPES, type FakeHead, fakeHead, fakeHeadId, fakeStatement, fakeStatementId } from "../test/fake-core.ts";
import { appWrite, deviceId } from "../test/fake-requests.ts";
import { type MadeInvite, makeInvite } from "../test/invites.ts";
import { giveLine, type Person, person, read, write } from "../test/people.ts";

const PHONE = deviceId(1);
const KEPT = deviceId(9);
const MULTIPLAYER = "2026-11-01";
const DAY_MS = 86_400_000;
const INVALID = [404, { error: "invite_invalid" }];

const backends: TestBackend[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function started(): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c", "dev-d"], multiplayerTerms: MULTIPLAYER });
  backends.push(backend);
  return backend;
}

/** The epoch entries of a fake head that lists the scope `peers` at `epoch`, beside the six scopes. */
function withPeers(epoch: number): NonNullable<FakeHead["epochs"]> {
  return [...FAKE_SCOPES.map((scope) => ({ scope, epoch: 1 })), { scope: "peers", epoch }];
}

/** The inviter: a person whose phone can lock a device out, with the heads and line statements the backend holds for it. */
interface Inviter extends Person {
  readonly backend: TestBackend;
  readonly heads: Uint8Array[];
  readonly line: Uint8Array[];
}

/**
 * Ana: a genesis that lists her phone and a `biometric` key, so her chain has a trusted signer and can rotate (crypto objects rule 343), the
 * multiplayer terms, and a line, which every invite route needs (rule 186, step 2a).
 */
async function inviter(backend: TestBackend): Promise<Inviter> {
  const signed = await devSignIn(backend, "dev-a");
  const genesis = fakeHead({ seq: 0, devices: [PHONE], biometric: true, epochs: withPeers(1), salt: "dev-a" });
  const answer = await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(genesis) }, [bearer(signed.token)]));
  expect(answer.status).toBe(200);
  const account = fakeHeadId(genesis);
  const ana: Inviter = { ...signed, backend, name: "dev-a", device: PHONE, account, id: encodeBase64url(account), heads: [genesis], line: [] };
  expect((await write(backend, ana, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
  const first = fakeStatement({ account: ana.id, n: 0, step: "first", seq: 0, at: backend.clock.now });
  expect((await write(backend, ana, "PUT", "/v1/people/line", { statement: encodeBase64url(first) })).status).toBe(200);
  ana.line.push(first);
  return ana;
}

/** A person who accepted the multiplayer terms and has a line: one who redeems. */
async function agreed(backend: TestBackend, name: string): Promise<Person> {
  const who = await person(backend, name);
  expect((await write(backend, who, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
  await giveLine(backend, who);
  return who;
}

/** The next head on Ana's stored chain: plain, listing the device she acts from, unless `more` says otherwise. */
function next(ana: Inviter, more: Partial<FakeHead> = {}): Uint8Array {
  const before = ana.heads.at(-1) ?? new Uint8Array();
  return fakeHead({ seq: ana.heads.length, devices: [ana.device], epochs: withPeers(1), prev: encodeBase64url(fakeHeadId(before)), ...more });
}

/** Posts a head with its line statement, if any, and keeps both when the backend stores the head. */
async function postHead(ana: Inviter, head: Uint8Array, line?: Uint8Array): Promise<RawAnswer> {
  const body = { head: encodeBase64url(head), ...(line === undefined ? {} : { line: encodeBase64url(line) }) };
  const answer = await ana.backend.send(json("POST", "/v1/bundle", body, [bearer(ana.token)]));
  if (answer.status === 200 && !ana.heads.some((held) => Buffer.from(held).equals(head))) {
    ana.heads.push(head);
    if (line !== undefined) {
      ana.line.push(line);
    }
  }
  return answer;
}

/** "Remove and lock out": a rotation head that keeps one device, posted with its handoff (rule 22). Answers the head too. */
async function lockOut(ana: Inviter): Promise<{ readonly answer: RawAnswer; readonly head: Uint8Array }> {
  const head = next(ana, { kind: "rotation", devices: [KEPT], epochs: withPeers(3), floors: [{ scope: "peers", epoch: 3 }] });
  const tip = ana.line.at(-1) ?? new Uint8Array();
  const handoff = fakeStatement({
    account: ana.id,
    n: ana.line.length,
    step: "rotate",
    seq: ana.heads.length,
    at: ana.backend.clock.now,
    prev: encodeBase64url(fakeStatementId(tip)),
  });
  return { answer: await postHead(ana, head, handoff), head };
}

/** Ana as she acts from the phone she kept, once the rotation stored: its proofs are the kept device's. */
const kept = (ana: Inviter): Inviter => ({ ...ana, device: KEPT });

async function invite(backend: TestBackend, inviterNow: Person): Promise<MadeInvite> {
  const made = makeInvite(inviterNow.account);
  const answer = await write(backend, inviterNow, "POST", "/v1/invites", made.body);
  expect([answer.status, answer.json]).toMatchObject([200, { id: made.path }]);
  return made;
}

const redeem = (backend: TestBackend, who: Person, made: MadeInvite) => write(backend, who, "POST", `/v1/invites/${made.path}/redemption`, made.redemption);
const peek = (backend: TestBackend, who: Person, made: MadeInvite) =>
  backend.send(json("POST", `/v1/invites/${made.path}/peek`, made.peek, [bearer(who.token)]));
const pair = (answer: RawAnswer) => [answer.status, answer.json];

/** Each of the user's invites as stored: whether used, when cancelled, in the order the ids are given. */
async function states(backend: TestBackend, ...invites: readonly MadeInvite[]): Promise<{ readonly used: boolean; readonly cancelled: number | null }[]> {
  const { rows } = await backend.pool.query("SELECT id, used IS NOT NULL AS used, cancelled FROM api.invites WHERE id = ANY($1::bytea[])", [
    invites.map((made) => made.id),
  ]);
  return invites.map((made) => {
    const row = rows.find((each: { id: Uint8Array }) => Buffer.from(each.id).equals(made.id)) as { used: boolean; cancelled: number | null };
    return { used: row.used, cancelled: row.cancelled };
  });
}

const OPEN = { used: false, cancelled: null };
const USED = { used: true, cancelled: null };
const cancelledAt = (at: number) => ({ used: false, cancelled: at });

/** The contact rows between two people, both ways. */
async function rowsBetween(backend: TestBackend, one: Person, two: Person): Promise<number> {
  const { rows } = await backend.pool.query(
    "SELECT count(*)::int AS n FROM api.contacts WHERE (user_id = $1 AND contact = $2) OR (user_id = $3 AND contact = $4)",
    [one.user, two.account, two.user, one.account],
  );
  return Number(rows[0]?.n ?? 0);
}

/** How many statements the backend sent the database while `run` ran: the reads a request made, compared between refusals. */
async function readsOf(run: () => Promise<RawAnswer>): Promise<{ readonly answer: unknown[]; readonly reads: number }> {
  const spy = vi.spyOn(pg.Client.prototype, "query");
  try {
    const answer = await run();
    return { answer: pair(answer), reads: spy.mock.calls.length };
  } finally {
    spy.mockRestore();
  }
}

/** Waits until `count` statements wait on a lock, those whose text names `table` if given. */
async function waitersReach(backend: TestBackend, count: number, table?: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const { rows } = await backend.pool.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND ($1::text IS NULL OR query LIKE '%' || $1 || '%')",
        [table ?? null],
      );
      expect(rows[0]?.n).toBe(count);
    },
    { timeout: 10_000, interval: 20 },
  );
}

/** Holds rows in a transaction of the test's own, as another request would, until `release` is called. */
async function holding(backend: TestBackend, sql: string, params: unknown[]): Promise<{ release(): Promise<void> }> {
  const client = await backend.pool.connect();
  await client.query("BEGIN");
  await client.query(sql, params);
  return {
    async release() {
      await client.query("COMMIT");
      client.release();
    },
  };
}

/** Starts each request in turn, each once the one before waits on a lock, then lets `held` go, and answers their answers in that order. */
async function queuedBehind(backend: TestBackend, held: { release(): Promise<void> }, starts: readonly (() => Promise<RawAnswer>)[]): Promise<RawAnswer[]> {
  const running: Promise<RawAnswer>[] = [];
  for (const [index, start] of starts.entries()) {
    running.push(start());
    await waitersReach(backend, index + 1);
  }
  await held.release();
  return Promise.all(running);
}

const holdingUser = (backend: TestBackend, who: Person) => holding(backend, "SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [who.user]);

describe("a rotation head ends the account's open invites (rule 198)", () => {
  it("cancels every invite neither used nor cancelled as delete_invite would, one past expires too, and leaves a used and a cancelled one as they were", async () => {
    const backend = await started();
    const ana = await inviter(backend);
    const ben = await agreed(backend, "dev-b");
    const cy = await agreed(backend, "dev-c");
    const one = await invite(backend, ana);
    const two = await invite(backend, ana);
    const used = await invite(backend, ana);
    const dropped = await invite(backend, ana);
    const old = await invite(backend, ana);
    expect(pair(await redeem(backend, ben, used))).toMatchObject([200, { inviter: ana.id }]);
    backend.clock.now += 1000;
    const droppedAt = backend.clock.now;
    expect(pair(await write(backend, ana, "DELETE", `/v1/invites/${dropped.path}`))).toEqual([200, {}]);
    // An invite past its 7 days, neither used nor cancelled: the rotation ends it too, whatever a clock reads at the 7-day edge.
    await backend.pool.query("UPDATE api.invites SET made = made - $2::bigint, expires = expires - $2::bigint WHERE id = $1", [old.id, 8 * DAY_MS]);

    backend.clock.now += 1000;
    const at = backend.clock.now;
    expect((await lockOut(ana)).answer.status).toBe(200);
    expect(await states(backend, one, two, used, dropped, old)).toEqual([cancelledAt(at), cancelledAt(at), USED, cancelledAt(droppedAt), cancelledAt(at)]);
    // The used invite's link stays, and "Not them" still answers for it from the kept phone.
    expect(await rowsBetween(backend, ana, ben)).toBe(2);
    const listed = (await read(backend, ana, "/v1/invites")).json?.invites as { id: string; cancelled?: number; used?: number }[];
    expect(listed.find((each) => each.id === one.path)).toMatchObject({ cancelled: at });
    expect(listed.find((each) => each.id === old.path)).toMatchObject({ cancelled: at });
    expect(listed.find((each) => each.id === used.path)).toMatchObject({ used: expect.any(Number) });
    expect(listed.find((each) => each.id === used.path)?.cancelled).toBeUndefined();

    // A look and a redemption of an invite the rotation ended: the one refusal, with the reads of one its inviter cancelled.
    for (const ask of [peek, redeem]) {
      const viaRotation = await readsOf(() => ask(backend, cy, one));
      const viaDelete = await readsOf(() => ask(backend, cy, dropped));
      expect(viaRotation).toEqual(viaDelete);
      expect(viaRotation.answer).toEqual(INVALID);
    }
    expect(await rowsBetween(backend, ana, cy)).toBe(0);
    expect(pair(await write(backend, kept(ana), "POST", `/v1/invites/${used.path}/undo`))).toEqual([200, { id: used.path, undone: at }]);
    expect(await rowsBetween(backend, ana, ben)).toBe(0);
  });

  it("is ended by no plain head, and a rotation head posted again ends nothing made after it", async () => {
    const backend = await started();
    const ana = await inviter(backend);
    const ben = await agreed(backend, "dev-b");
    const before = await invite(backend, ana);
    backend.clock.now += 1000;
    expect((await postHead(ana, next(ana))).status).toBe(200);
    expect(await states(backend, before)).toEqual([OPEN]);

    backend.clock.now += 1000;
    const at = backend.clock.now;
    const { answer, head } = await lockOut(ana);
    expect(answer.status).toBe(200);
    // The kept phone makes an invite after the lock-out, and the same rotation head comes again byte for byte: it is answered as stored, and
    // ends nothing (rule 22, step 2).
    const phone = kept(ana);
    const after = await invite(backend, phone);
    backend.clock.now += 1000;
    expect(pair(await postHead(ana, head))).toEqual([200, { seq: 2, id: encodeBase64url(fakeHeadId(head)) }]);
    expect(await states(backend, before, after)).toEqual([cancelledAt(at), OPEN]);
    expect(pair(await redeem(backend, ben, after))).toMatchObject([200, { inviter: ana.id }]);
  });

  it("is never undone: not by a later head, the invite's own retry, a cancel, or a look", async () => {
    const backend = await started();
    const ana = await inviter(backend);
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    backend.clock.now += 1000;
    const at = backend.clock.now;
    expect((await lockOut(ana)).answer.status).toBe(200);
    const phone = kept(ana);
    backend.clock.now += 1000;
    expect((await postHead(phone, next(phone, { epochs: withPeers(3) }))).status).toBe(200);
    // The same invite posted again is answered as stored (rule 186, step 3), and stays cancelled; a cancel of it changes nothing.
    expect(pair(await write(backend, phone, "POST", "/v1/invites", made.body))).toEqual([
      200,
      { id: made.path, kind: "person", made: at - 1000, expires: at - 1000 + 7 * DAY_MS },
    ]);
    expect(pair(await write(backend, phone, "DELETE", `/v1/invites/${made.path}`))).toEqual([200, {}]);
    expect(pair(await peek(backend, ben, made))).toEqual(INVALID);
    expect(pair(await redeem(backend, ben, made))).toEqual(INVALID);
    expect(await states(backend, made)).toEqual([cancelledAt(at)]);
  });
});

describe("a rotation and a redemption of the same account, at once (rule 234)", () => {
  it("never wait in a circle: a rotation that holds the invite first ends it, and the redemption after it is refused", async () => {
    const backend = await started();
    const ana = await inviter(backend);
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    // The test holds Ana's row: the rotation holds the invite's row and waits on hers; the redemption waits on the invite's row behind it.
    // Had the rotation taken Ana's row first and the invite's after, the two would wait on each other here.
    const answers = await queuedBehind(backend, await holdingUser(backend, ana), [async () => (await lockOut(ana)).answer, () => redeem(backend, ben, made)]);
    expect(answers.map(pair)).toEqual([[200, expect.anything()], INVALID]);
    expect(await states(backend, made)).toEqual([cancelledAt(backend.clock.now)]);
    expect(await rowsBetween(backend, ana, ben)).toBe(0);
  });

  it("never wait in a circle: a redemption that holds the invite first uses it, and the rotation after it leaves it used, with its rows", async () => {
    const backend = await started();
    const ana = await inviter(backend);
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    const other = await invite(backend, ana);
    const answers = await queuedBehind(backend, await holdingUser(backend, ana), [() => redeem(backend, ben, made), async () => (await lockOut(ana)).answer]);
    expect(answers.map(pair)).toEqual([
      [200, expect.objectContaining({ inviter: ana.id })],
      [200, expect.anything()],
    ]);
    expect(await states(backend, made, other)).toEqual([USED, cancelledAt(backend.clock.now)]);
    expect(await rowsBetween(backend, ana, ben)).toBe(2);
    // Linked before the lock-out: the kept phone answers "Not them" for it, as for any redemption.
    expect(pair(await write(backend, kept(ana), "POST", `/v1/invites/${made.path}/undo`))).toEqual([200, { id: made.path, undone: backend.clock.now }]);
    expect(await rowsBetween(backend, ana, ben)).toBe(0);
  });

  it("ends an invite stored after the rotation read the open ones: it starts again, and never waits on an invite row while it holds the user's", async () => {
    const backend = await started();
    const ana = await inviter(backend);
    const made = await invite(backend, ana);
    // The test holds Ana's row to share: the rotation holds the open invite and waits on her row, and an invite can still be stored, as a
    // post_invite that took her row just before the rotation would have stored it.
    const share = await holding(backend, "SELECT 1 FROM api.users WHERE id = $1 FOR SHARE", [ana.user]);
    const rotation = lockOut(ana);
    await waitersReach(backend, 1, "api.users");
    const late = makeInvite(ana.account);
    const now = backend.clock.now;
    const inserting = await backend.pool.connect();
    try {
      await inserting.query("BEGIN");
      await inserting.query("SET LOCAL lock_timeout = '5s'");
      await inserting.query("INSERT INTO api.invites (id, user_id, kind, lookup, made, expires, card) VALUES ($1, $2, 'person', $3, $4, $5, $6)", [
        late.id,
        ana.user,
        late.lookup,
        now,
        now + 7 * DAY_MS,
        decodeBase64url(late.body.card),
      ]);
      await inserting.query("COMMIT");
    } finally {
      inserting.release();
    }
    // Another request holds the late invite's row, as a redemption of it would while it waits on Ana's row.
    const lateHeld = await holding(backend, "SELECT id FROM api.invites WHERE id = $1 FOR UPDATE", [late.id]);
    await share.release();
    // The rotation finds the late invite open and not held, lets everything go and starts again: it now waits on the late invite's row.
    await waitersReach(backend, 1, "api.invites");
    const probe = await backend.pool.connect();
    try {
      await probe.query("BEGIN");
      // Ana's row is free while it waits: it holds no user row before an invite row.
      expect((await probe.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE NOWAIT", [ana.user])).rows).toHaveLength(1);
      await probe.query("ROLLBACK");
    } finally {
      probe.release();
    }
    await lateHeld.release();
    expect((await rotation).answer.status).toBe(200);
    expect(await states(backend, made, late)).toEqual([cancelledAt(now), cancelledAt(now)]);
  });
});

/**
 * Whoever holds the phone that is being locked out: a session of Ana's, registered under the phone's entry or never registered (one never
 * registered survives the rotation, as rule 198 ends the sessions of a removed device's registration), whose proof is the phone's. Its
 * post_invite and Ana's rotation are queued behind her held row in the order `first` says. Answers both answers.
 */
async function thiefRace(
  backend: TestBackend,
  ana: Inviter,
  made: MadeInvite,
  how: { readonly registered: boolean; readonly first: "rotation" | "invite" },
): Promise<{ readonly rotated: RawAnswer | undefined; readonly posted: RawAnswer | undefined }> {
  const thief = await devSignIn(backend, "dev-a");
  if (how.registered) {
    expect((await backend.send(appWrite(backend, thief.token, PHONE, json("PUT", `/v1/devices/${PHONE}`, { platform: "ios" })))).status).toBe(200);
  }
  const fromThief: Person = { ...ana, token: thief.token, session: thief.session };
  const rotation = async () => (await lockOut(ana)).answer;
  const posting = () => write(backend, fromThief, "POST", "/v1/invites", made.body);
  const rotationFirst = how.first === "rotation";
  const answers = await queuedBehind(backend, await holdingUser(backend, ana), rotationFirst ? [rotation, posting] : [posting, rotation]);
  return rotationFirst ? { rotated: answers[0], posted: answers[1] } : { rotated: answers[1], posted: answers[0] };
}

/** The user's live sessions. */
async function liveSessions(backend: TestBackend, who: Person): Promise<number> {
  const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM api.sessions WHERE user_id = $1 AND revoked IS NULL", [who.user]);
  return Number(rows[0]?.n ?? 0);
}

describe("an invite posted from a device the rotation removes, at once (rule 186)", () => {
  for (const registered of [true, false]) {
    const from = registered ? "registered under the phone" : "that never registered";
    it(`makes nothing when the rotation goes first, from a session ${from}`, async () => {
      const backend = await started();
      const ana = await inviter(backend);
      const made = makeInvite(ana.account);
      const { rotated, posted } = await thiefRace(backend, ana, made, { registered, first: "rotation" });
      expect(rotated?.status).toBe(200);
      // The rotation removed the phone while the post waited for Ana's row: whatever its session, the device it proves with is listed no
      // more, and it makes nothing.
      expect(pair(posted as RawAnswer)).toEqual([401, { error: "unauthenticated" }]);
      expect((await backend.pool.query("SELECT 1 FROM api.invites WHERE id = $1", [made.id])).rows).toHaveLength(0);
      // Ana's own session stays, and the thief's too when it never registered: the session isn't what stops it.
      expect(await liveSessions(backend, ana)).toBe(registered ? 1 : 2);
    });

    it(`ends the invite when the invite goes first, from a session ${from}`, async () => {
      const backend = await started();
      const ana = await inviter(backend);
      const made = makeInvite(ana.account);
      const { rotated, posted } = await thiefRace(backend, ana, made, { registered, first: "invite" });
      // Stored before the rotation took Ana's row, after it read the unused invites: the rotation starts again and ends it.
      expect([rotated?.status, posted?.status]).toEqual([200, 200]);
      expect(await states(backend, made)).toEqual([cancelledAt(backend.clock.now)]);
    });
  }
});
