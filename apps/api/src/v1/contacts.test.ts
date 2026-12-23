// Linking two people at the backend (rules 229 to 235, and rules 121, 178, 186 to 188 and 204 as 1.76 amends them), against the real backend
// and its real Postgres, with the fake core's heads and proofs: a look that changes nothing, a redemption that makes both rows and the
// redeemer's card, "Not them", the redeemer's list, each account's own rows, the cards between contacts paged by each reader's `seq`, the purge
// in both directions, and the one order of locks, with true concurrency where two requests race (the database's own locks decide, and a
// test holds a row in a transaction of its own to fix an interleaving). Nothing here reads the loop mode: lab is the same (the people spec,
// rule 31). Every account here is a fake head's id: no real person's.
import { randomBytes } from "node:crypto";
import { CONTACT_LIMITS } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RawAnswer, START, startBackend, type TestBackend } from "../test/backend.ts";
import { type MadeInvite, makeInvite, opaque } from "../test/invites.ts";
import { giveLine, type Person, person, read, renewed, write } from "../test/people.ts";
import { deleteBoxesTo } from "./contact-boxes.ts";
import { USER_TABLES } from "./deletion.ts";
import { Locks } from "./transaction.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const MULTIPLAYER = "2026-11-01";
const DAY_MS = 86_400_000;
const UNDO_MS = CONTACT_LIMITS.undoMs;
const INVALID = [404, { error: "invite_invalid" }];
const NAMES = ["dev-a", "dev-b", "dev-c", "dev-d", "dev-e", "dev-f", "dev-g", "dev-h", "dev-i", "dev-j"];

async function started(): Promise<TestBackend> {
  const backend = await startBackend({ devNames: NAMES, multiplayerTerms: MULTIPLAYER });
  backends.push(backend);
  return backend;
}

/** A person who accepted the multiplayer terms and has a line: what every invite route needs of its user (rules 186 and 188). */
async function agreed(backend: TestBackend, name: string): Promise<Person> {
  const who = await person(backend, name);
  expect((await write(backend, who, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
  await giveLine(backend, who);
  return who;
}

/** `names` agreed, a day on, so each makes 30 invites a UTC day rather than its first day's 5 (rule 186), each renewed. */
async function people(backend: TestBackend, ...names: string[]): Promise<Person[]> {
  const made: Person[] = [];
  for (const name of names) {
    made.push(await agreed(backend, name));
  }
  backend.clock.now += DAY_MS;
  return Promise.all(made.map((who) => renewed(backend, who)));
}

/** Moves the clock to `at`, renewing each session at most 29 days apart on the way, and answers them renewed. */
async function until(backend: TestBackend, at: number, ...who: Person[]): Promise<Person[]> {
  let now = who;
  while (backend.clock.now < at) {
    backend.clock.now = Math.min(at, backend.clock.now + 29 * DAY_MS);
    now = await Promise.all(now.map((each) => renewed(backend, each)));
  }
  return now;
}

async function invite(backend: TestBackend, inviter: Person): Promise<MadeInvite> {
  const made = makeInvite(inviter.account);
  const answer = await write(backend, inviter, "POST", "/v1/invites", made.body);
  expect([answer.status, answer.json]).toMatchObject([200, { id: made.path }]);
  return made;
}

const redeem = (backend: TestBackend, who: Person, made: MadeInvite, body: unknown = made.redemption) =>
  write(backend, who, "POST", `/v1/invites/${made.path}/redemption`, body);
const peek = (backend: TestBackend, who: Person, made: MadeInvite, extra: Record<string, unknown> = {}) =>
  backend.send({
    method: "POST",
    target: `/v1/invites/${made.path}/peek`,
    headers: [
      ["authorization", `Bearer ${who.token}`],
      ["content-type", "application/json"],
    ],
    body: JSON.stringify({ ...made.peek, ...extra }),
  });
const undo = (backend: TestBackend, who: Person, made: MadeInvite) => write(backend, who, "POST", `/v1/invites/${made.path}/undo`);
const putCards = (backend: TestBackend, who: Person, cards: readonly { readonly to: Person | string; readonly rev: number; readonly card: string }[]) =>
  write(backend, who, "PUT", "/v1/contact-cards", { cards: cards.map((each) => ({ ...each, to: typeof each.to === "string" ? each.to : each.to.id })) });

const putPhotos = (backend: TestBackend, who: Person, photos: readonly { readonly to: Person | string; readonly rev: number; readonly photo: string }[]) =>
  write(backend, who, "PUT", "/v1/contact-photos", { photos: photos.map((each) => ({ ...each, to: typeof each.to === "string" ? each.to : each.to.id })) });

const pair = (answer: RawAnswer) => [answer.status, answer.json];
/** The boxes a `list_contact_cards` answer holds. */
const boxesIn = (answer: RawAnswer) => (answer.json?.cards ?? []) as { readonly seq: number; readonly from: string }[];

/** Links `inviter` and `redeemer` as a redemption does, and answers the invite. */
async function link(backend: TestBackend, inviter: Person, redeemer: Person): Promise<MadeInvite> {
  const made = await invite(backend, inviter);
  expect(pair(await redeem(backend, redeemer, made))).toMatchObject([200, { inviter: inviter.id }]);
  return made;
}

/** Every contact row, as (owner's account, contact's account, made), in a stable order. */
async function allRows(backend: TestBackend): Promise<string[]> {
  const { rows } = await backend.pool.query(
    "SELECT u.account AS owner, c.contact, c.made FROM api.contacts c JOIN api.users u ON u.id = c.user_id ORDER BY u.account, c.contact",
  );
  return rows
    .map((row: { owner: Uint8Array; contact: Uint8Array; made: number }) => `${encodeBase64url(row.owner)}>${encodeBase64url(row.contact)}@${row.made}`)
    .sort();
}

/** Every box, as (writer's account, reader's account, rev). */
async function allBoxes(backend: TestBackend): Promise<string[]> {
  const { rows } = await backend.pool.query(
    "SELECT w.account AS writer, r.account AS reader, c.rev FROM api.contact_cards c JOIN api.users w ON w.id = c.user_id JOIN api.users r ON r.id = c.reader " +
      "ORDER BY w.account, r.account",
  );
  return rows
    .map((row: { writer: Uint8Array; reader: Uint8Array; rev: number }) => `${encodeBase64url(row.writer)}>${encodeBase64url(row.reader)}#${row.rev}`)
    .sort();
}

/** Every photo box, as (writer's account, reader's account, rev). */
async function allPhotos(backend: TestBackend): Promise<string[]> {
  const { rows } = await backend.pool.query(
    "SELECT w.account AS writer, r.account AS reader, c.rev FROM api.contact_photos c JOIN api.users w ON w.id = c.user_id JOIN api.users r ON r.id = c.reader",
  );
  return rows
    .map((row: { writer: Uint8Array; reader: Uint8Array; rev: number }) => `${encodeBase64url(row.writer)}>${encodeBase64url(row.reader)}#${row.rev}`)
    .sort();
}

const rowOf = (owner: Person, contact: Person, made: number) => `${owner.id}>${contact.id}@${made}`;
const boxOf = (writer: Person, reader: Person, rev: number) => `${writer.id}>${reader.id}#${rev}`;

/** Gives `who` `count` contact rows naming accounts the backend doesn't hold, as if each were linked long ago. */
async function fillRows(backend: TestBackend, who: Person, count: number): Promise<void> {
  await backend.pool.query(
    "INSERT INTO api.contacts (user_id, contact, made) SELECT $1, decode(md5($2 || n::text) || md5('x' || $2 || n::text), 'hex'), 0 FROM generate_series(1, $3) AS n",
    [who.user, encodeBase64url(randomBytes(8)), count],
  );
}

/** Asks `who`'s deletion, already due, as `post_deletion` stores one (rule 118), and marks it started when `started` says (rule 121, step 1). */
async function deletionOf(backend: TestBackend, who: Person, begun = false): Promise<void> {
  await backend.pool.query("INSERT INTO api.deletions (user_id, proof, device, requested, due, started) VALUES ($1, $2, $3, $4, $4, $5)", [
    who.user,
    new Uint8Array(64),
    new Uint8Array(16),
    backend.clock.now,
    begun ? backend.clock.now : null,
  ]);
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

/** Waits until `count` statements wait on a row lock. */
async function waitersReach(backend: TestBackend, count: number): Promise<void> {
  await vi.waitFor(
    async () => {
      const { rows } = await backend.pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'");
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

/** Holds these people's user rows, in increasing order of user id, as another request would, until released. */
function holdingUsers(backend: TestBackend, who: readonly Person[]): Promise<{ release(): Promise<void> }> {
  return holding(backend, 'SELECT 1 FROM api.users WHERE id = ANY($1::text[]) ORDER BY id COLLATE "C" FOR UPDATE', [who.map((each) => each.user)]);
}

/**
 * Starts each request in turn, each once the one before waits on a row `held` holds, then lets go: so they overlap for certain, and take the
 * rows in the order they queued. Answers their answers, in that order.
 */
async function queuedBehind(backend: TestBackend, held: { release(): Promise<void> }, starts: readonly (() => Promise<RawAnswer>)[]): Promise<RawAnswer[]> {
  const running: Promise<RawAnswer>[] = [];
  for (const [index, start] of starts.entries()) {
    running.push(start());
    await waitersReach(backend, index + 1);
  }
  await held.release();
  return Promise.all(running);
}

describe("line_required (rules 186 and 188, step 2a)", () => {
  it("refuses an invite and a redemption from an account with no line after restricted and terms_required, before any invite is read; a look from one is answered", async () => {
    const backend = await started();
    const [ana] = await people(backend, "dev-a");
    const made = await invite(backend, ana as Person);
    const ben = await person(backend, "dev-b");
    // No terms and no line: terms_required, before the line.
    expect(pair(await write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body))).toEqual([403, { error: "terms_required" }]);
    expect(pair(await redeem(backend, ben, made))).toEqual([403, { error: "terms_required" }]);
    expect((await write(backend, ben, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
    expect(pair(await write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body))).toEqual([403, { error: "line_required" }]);
    expect(pair(await redeem(backend, ben, made))).toEqual([403, { error: "line_required" }]);
    // Before the invite is read: an unknown invite is answered alike.
    expect(pair(await redeem(backend, ben, makeInvite(ana?.account as Uint8Array)))).toEqual([403, { error: "line_required" }]);
    // A look asks no line.
    expect(pair(await peek(backend, ben, made))).toMatchObject([200, { id: made.path }]);
    // Restricted and no line: restricted, and a look from one is refused restricted too.
    await backend.pool.query("INSERT INTO api.restrictions (user_id, reason, at) VALUES ($1, 'spam', $2)", [ben.user, backend.clock.now]);
    expect(pair(await write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body))).toEqual([403, { error: "restricted" }]);
    expect(pair(await redeem(backend, ben, made))).toEqual([403, { error: "restricted" }]);
    expect(pair(await peek(backend, ben, made))).toEqual([403, { error: "restricted" }]);
    expect((await backend.pool.query("SELECT used FROM api.invites WHERE id = $1", [made.id])).rows).toEqual([{ used: null }]);
  });
});

describe("post_invite (rule 186, as 1.76 amends it)", () => {
  it("keeps the card's box with the invite, and a retry changes nothing, its card included", async () => {
    const backend = await started();
    const [ana] = (await people(backend, "dev-a")) as [Person];
    const made = await invite(backend, ana);
    expect((await write(backend, ana, "POST", "/v1/invites", { ...made.body, card: opaque(50) })).status).toBe(200);
    const { rows } = await backend.pool.query("SELECT card FROM api.invites WHERE id = $1", [made.id]);
    expect(encodeBase64url(rows[0].card)).toBe(made.body.card);
  });

  it("refuses an invite made after the purge's step 1 (deletion_started), and one from an account at 5000 rows (too_many_contacts)", async () => {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    await deletionOf(backend, ana, true);
    expect(pair(await write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body))).toEqual([409, { error: "deletion_started" }]);
    await fillRows(backend, ben, CONTACT_LIMITS.rows - 1);
    expect((await write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body)).status).toBe(200);
    await fillRows(backend, ben, 1);
    expect(pair(await write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body))).toEqual([409, { error: "too_many_contacts" }]);
  });
});

describe("post_invite_peek (rule 229)", () => {
  it("answers the invite, its card and the inviter's record as get_person would with n, and changes nothing", async () => {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    const statement = (await backend.pool.query("SELECT statement FROM api.peer_lines WHERE user_id = $1", [ana.user])).rows[0].statement;
    const made = await invite(backend, ana);
    const expected = { id: made.path, kind: "person", inviter: ana.id, expires: backend.clock.now + 7 * DAY_MS, card: made.body.card };
    expect(pair(await peek(backend, ben, made))).toEqual([200, { ...expected, person: { first: encodeBase64url(statement), line: [] } }]);
    expect(pair(await peek(backend, ben, made, { n: 0 }))).toEqual([
      200,
      { ...expected, person: { first: encodeBase64url(statement), line: [encodeBase64url(statement)] } },
    ]);
    const invites = await backend.pool.query("SELECT used_by, used, join_proof, first_id, undone FROM api.invites WHERE id = $1", [made.id]);
    expect(invites.rows).toEqual([{ used_by: null, used: null, join_proof: null, first_id: null, undone: null }]);
    expect([await allRows(backend), await allBoxes(backend)]).toEqual([[], []]);
    expect(pair(await peek(backend, ana, made))).toEqual([400, { error: "own_account" }]);
    // Never related by a look: get_person still refuses.
    expect(pair(await read(backend, ben, `/v1/people/${ana.id}`))).toEqual([404, { error: "person_unknown" }]);
  });

  it("refuses alike, with the same reads, a look and a redemption for every case of step 7, and takes one at expires", async () => {
    const backend = await started();
    const [ana, ben, cy, dee] = (await people(backend, "dev-a", "dev-b", "dev-c", "dev-d")) as [Person, Person, Person, Person];
    // One look and one redemption to begin with, so the hour's first request, which marks the device seen, is behind them.
    const warm = await invite(backend, ana);
    expect((await peek(backend, ben, warm)).status).toBe(200);
    expect((await read(backend, ben, "/v1/contacts")).status).toBe(200);
    const cases: [string, MadeInvite][] = [];
    cases.push(["no invite", makeInvite(ana.account)]);
    const wrong = await invite(backend, ana);
    cases.push(["a wrong lookup key", { ...wrong, peek: { lookup_key: opaque(32) }, redemption: { ...wrong.redemption, lookup_key: opaque(32) } }]);
    const cancelled = await invite(backend, ana);
    expect((await write(backend, ana, "DELETE", `/v1/invites/${cancelled.path}`)).status).toBe(200);
    cases.push(["cancelled", cancelled]);
    const usedByAnother = await invite(backend, ana);
    expect((await redeem(backend, dee, usedByAnother)).status).toBe(200);
    cases.push(["used by another", usedByAnother]);
    const undone = await invite(backend, ana);
    expect((await redeem(backend, cy, undone)).status).toBe(200);
    expect((await undo(backend, ana, undone)).status).toBe(200);
    cases.push(["undone", undone]);
    // The inviter's own state: each its own inviter, so the others stay open.
    const states: [string, (who: Person) => Promise<void>][] = [
      [
        "restricted",
        (who) => backend.pool.query("INSERT INTO api.restrictions (user_id, reason, at) VALUES ($1, 'spam', 0)", [who.user]).then(() => undefined),
      ],
      ["below the terms", (who) => backend.pool.query("UPDATE api.terms SET version = '2026-10-01' WHERE user_id = $1", [who.user]).then(() => undefined)],
      ["deletion started", (who) => deletionOf(backend, who, true)],
      ["at 5000 rows", (who) => fillRows(backend, who, CONTACT_LIMITS.rows)],
      ["blocking the looker", async (who) => void (await write(backend, who, "PUT", `/v1/blocks/${ben.id}`))],
      ["blocked by the looker", async (who) => void (await write(backend, ben, "PUT", `/v1/blocks/${who.id}`))],
    ];
    for (const [index, [name, apply]] of states.entries()) {
      const inviter = await agreed(backend, NAMES[4 + index] as string);
      const made = await invite(backend, inviter);
      await apply(inviter);
      cases.push([name, made]);
    }
    const expired = await invite(backend, ana);
    backend.clock.now += 7 * DAY_MS;
    const [benNow, anaNow] = (await Promise.all([renewed(backend, ben), renewed(backend, ana)])) as [Person, Person];
    expect((await peek(backend, benNow, expired)).status).toBe(200);
    backend.clock.now += 1;
    cases.push(["expired", expired]);
    // Once more, so the hour's first request after the clock moved is behind the counted ones.
    expect((await read(backend, benNow, "/v1/contacts")).status).toBe(200);
    const looks: { readonly name: string; readonly answer: unknown[]; readonly reads: number }[] = [];
    const redemptions: { readonly name: string; readonly answer: unknown[]; readonly reads: number }[] = [];
    for (const [name, made] of cases) {
      looks.push({ name, ...(await readsOf(() => peek(backend, benNow, made))) });
      redemptions.push({ name, ...(await readsOf(() => redeem(backend, benNow, made))) });
    }
    for (const each of [...looks, ...redemptions]) {
      expect(each.answer, each.name).toEqual(INVALID);
    }
    // The count is of real statements: each request sent many, and every refusal the same number.
    expect(looks[0]?.reads).toBeGreaterThan(5);
    expect(redemptions[0]?.reads).toBeGreaterThan(5);
    expect(new Set(looks.map((each) => each.reads)).size, JSON.stringify(looks)).toBe(1);
    expect(new Set(redemptions.map((each) => each.reads)).size, JSON.stringify(redemptions)).toBe(1);
    expect(anaNow.id).toBe(ana.id);
  });

  it("counts 60 looks an hour, refused ones too, and refuses the 61st with Retry-After", async () => {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    const made = await invite(backend, ana);
    const unknown = makeInvite(ana.account);
    for (let look = 0; look < 60; look += 1) {
      expect((await peek(backend, ben, look % 2 === 0 ? made : unknown)).status).toBe(look % 2 === 0 ? 200 : 404);
    }
    const refused = await peek(backend, ben, made);
    expect(pair(refused)).toEqual([429, { error: "rate_limited" }]);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    backend.clock.now += 3_600_000;
    expect((await peek(backend, await renewed(backend, ben), made)).status).toBe(200);
  });

  it("answers its redeemer with used for 30 days from used, not after, and not once undone", async () => {
    const backend = await started();
    let [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    const made = await invite(backend, ana);
    const used = backend.clock.now;
    expect((await redeem(backend, ben, made)).status).toBe(200);
    expect(pair(await peek(backend, ben, made))).toMatchObject([200, { used }]);
    [ana, ben] = (await until(backend, used + UNDO_MS, ana, ben)) as [Person, Person];
    expect(pair(await peek(backend, ben, made))).toMatchObject([200, { used }]);
    expect(pair(await redeem(backend, ben, made))).toEqual([200, { id: made.path, kind: "person", inviter: ana.id, used }]);
    backend.clock.now += 1;
    expect(pair(await peek(backend, ben, made))).toEqual(INVALID);
    expect(pair(await redeem(backend, ben, made))).toEqual(INVALID);
    const second = await invite(backend, ana);
    expect((await redeem(backend, ben, second)).status).toBe(200);
    expect((await undo(backend, ana, second)).status).toBe(200);
    expect(pair(await peek(backend, ben, second))).toEqual(INVALID);
    expect(pair(await redeem(backend, ben, second))).toEqual(INVALID);
  });
});

describe("post_redemption (rule 188, as 1.76 amends it)", () => {
  it("writes both rows once, the redeemer's card to the inviter at rev 1, and a retry changes nothing", async () => {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    const made = await invite(backend, ana);
    const used = backend.clock.now;
    expect((await redeem(backend, ben, made)).status).toBe(200);
    expect(await allRows(backend)).toEqual([rowOf(ana, ben, used), rowOf(ben, ana, used)].sort());
    expect(await allBoxes(backend)).toEqual([boxOf(ben, ana, 1)]);
    backend.clock.now += 1000;
    expect(pair(await redeem(backend, ben, made, { ...made.redemption, card: opaque(40), proof: opaque(32) }))).toEqual([
      200,
      { id: made.path, kind: "person", inviter: ana.id, used },
    ]);
    expect(await allRows(backend)).toEqual([rowOf(ana, ben, used), rowOf(ben, ana, used)].sort());
    const cards = await read(backend, ana, "/v1/contact-cards");
    expect(cards.json).toEqual({ cards: [{ from: ben.id, rev: 1, card: made.redemption.card, stored: used, seq: 1 }] });
    const { rows } = await backend.pool.query("SELECT join_proof, first_id FROM api.invites WHERE id = $1", [made.id]);
    expect(rows.map((row) => [encodeBase64url(row.join_proof), encodeBase64url(row.first_id)])).toEqual([[made.redemption.proof, made.redemption.first]]);
  });

  it("leaves a row already held as it was, and deletes the cards of an earlier link both ways", async () => {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    const first = await link(backend, ana, ben);
    const linked = backend.clock.now;
    expect(pair(await putCards(backend, ana, [{ to: ben, rev: 5, card: opaque(30) }]))).toEqual([200, { cards: [{ to: ben.id, rev: 5 }] }]);
    // Ben drops his row, and his last card to Ana stays; Ana keeps hers. A new link from Ben's side makes his row again and leaves hers.
    expect((await write(backend, ben, "DELETE", `/v1/contacts/${ana.id}`)).status).toBe(200);
    expect(await allBoxes(backend)).toEqual([boxOf(ana, ben, 5), boxOf(ben, ana, 1)].sort());
    backend.clock.now += 5000;
    const again = await link(backend, ben, ana);
    expect(again.path).not.toBe(first.path);
    expect(await allRows(backend)).toEqual([rowOf(ana, ben, linked), rowOf(ben, ana, backend.clock.now)].sort());
    expect(await allBoxes(backend)).toEqual([boxOf(ana, ben, 1)]);
  });

  it("refuses the redeemer at 5000 rows none naming the inviter (too_many_contacts), and an inviter at 5000 as invite_invalid", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    const made = await invite(backend, ana);
    const fromBen = await invite(backend, ben);
    await fillRows(backend, ben, CONTACT_LIMITS.rows);
    expect(pair(await redeem(backend, ben, made))).toEqual([409, { error: "too_many_contacts" }]);
    expect(pair(await peek(backend, ben, made))).toEqual([409, { error: "too_many_contacts" }]);
    // One of the 5000 naming the inviter: it passes.
    await backend.pool.query("UPDATE api.contacts SET contact = $2 WHERE ctid = (SELECT ctid FROM api.contacts WHERE user_id = $1 LIMIT 1)", [
      ben.user,
      ana.account,
    ]);
    expect((await redeem(backend, ben, made)).status).toBe(200);
    // Ben, the inviter now, at 5000 rows none naming Cy: his invite opens for no one, with the one refusal.
    expect(pair(await redeem(backend, cy, fromBen))).toEqual(INVALID);
    expect(pair(await peek(backend, cy, fromBen))).toEqual(INVALID);
  });

  it("answers its own redeemer's retry of an undone invite, or one past 30 days, invite_invalid before it looks at the 5000 rows (step 5 to step 7)", async () => {
    const backend = await started();
    let [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    const undone = await link(backend, ana, ben);
    const late = await invite(backend, ana);
    const used = backend.clock.now;
    expect((await undo(backend, ana, undone)).status).toBe(200);
    // Ben links again through the second invite; then his rows are 5000, none of them naming Ana.
    expect((await redeem(backend, ben, late)).status).toBe(200);
    await backend.pool.query("DELETE FROM api.contacts WHERE user_id = $1", [ben.user]);
    await fillRows(backend, ben, CONTACT_LIMITS.rows);
    expect(pair(await redeem(backend, ben, undone))).toEqual(INVALID);
    expect(pair(await peek(backend, ben, undone))).toEqual(INVALID);
    // Within 30 days the retry of the other is answered, whatever the rows; 1 ms past them it is invite_invalid, not too_many_contacts.
    expect(pair(await redeem(backend, ben, late))).toMatchObject([200, { used }]);
    [ana, ben] = (await until(backend, used + UNDO_MS + 1, ana, ben)) as [Person, Person];
    expect(pair(await redeem(backend, ben, late))).toEqual(INVALID);
    expect(pair(await peek(backend, ben, late))).toEqual(INVALID);
  });

  it("refuses an invite whose inviter's or redeemer's deletion has started, so no new row names an account being purged", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    const fromAna = await invite(backend, ana);
    const fromCy = await invite(backend, cy);
    await deletionOf(backend, ben, true);
    expect(pair(await redeem(backend, ben, fromAna))).toEqual(INVALID);
    await deletionOf(backend, cy, true);
    expect(pair(await redeem(backend, ana, fromCy))).toEqual(INVALID);
    expect(await allRows(backend)).toEqual([]);
  });

  it("follows a forwarded link: a third account redeems, the account meant is refused, and the inviter's undo shows undone to the third", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    const made = await invite(backend, ana);
    const used = backend.clock.now;
    expect((await redeem(backend, cy, made)).status).toBe(200);
    expect(pair(await redeem(backend, ben, made))).toEqual(INVALID);
    expect(pair(await peek(backend, ben, made))).toEqual(INVALID);
    expect((await read(backend, cy, "/v1/invites/redeemed")).json).toEqual({ redemptions: [{ id: made.path, inviter: ana.id, used }] });
    backend.clock.now += 1000;
    expect(pair(await undo(backend, ana, made))).toEqual([200, { id: made.path, undone: used + 1000 }]);
    expect((await read(backend, cy, "/v1/invites/redeemed")).json).toEqual({ redemptions: [{ id: made.path, inviter: ana.id, used, undone: used + 1000 }] });
    expect(pair(await redeem(backend, cy, made))).toEqual(INVALID);
    expect(pair(await peek(backend, cy, made))).toEqual(INVALID);
    expect([await allRows(backend), await allBoxes(backend)]).toEqual([[], []]);
    const listed = (await read(backend, ana, "/v1/invites")).json?.invites as Record<string, unknown>[];
    expect(listed[0]).toMatchObject({ used, used_by: cy.id, undone: used + 1000 });
  });
});

describe("post_invite_undo (rule 230)", () => {
  it("is taken at used plus 30 days and refused 1 ms past; a second undo is answered as the first, even past the 30 days", async () => {
    const backend = await started();
    let [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    const late = await link(backend, ana, ben);
    const lateUsed = backend.clock.now;
    const early = await link(backend, ana, cy);
    // Undone at once, so a repeat past the window is answered as the first.
    expect(pair(await undo(backend, ana, early))).toEqual([200, { id: early.path, undone: lateUsed }]);
    [ana, ben, cy] = (await until(backend, lateUsed + UNDO_MS, ana, ben, cy)) as [Person, Person, Person];
    const atEdge = await link(backend, ana, cy);
    backend.clock.now = lateUsed + UNDO_MS + 1;
    ana = await renewed(backend, ana);
    expect(pair(await undo(backend, ana, late))).toEqual(INVALID);
    expect(await allRows(backend)).toEqual(
      [rowOf(ana, ben, lateUsed), rowOf(ben, ana, lateUsed), rowOf(ana, cy, lateUsed + UNDO_MS), rowOf(cy, ana, lateUsed + UNDO_MS)].sort(),
    );
    expect(pair(await undo(backend, ana, early))).toEqual([200, { id: early.path, undone: lateUsed }]);
    // At exactly used plus 30 days: a link made at lateUsed + UNDO_MS, undone at lateUsed + 2 * UNDO_MS.
    [ana] = (await until(backend, lateUsed + 2 * UNDO_MS, ana)) as [Person];
    expect(pair(await undo(backend, ana, atEdge))).toEqual([200, { id: atEdge.path, undone: lateUsed + 2 * UNDO_MS }]);
  });

  it("deletes both rows and both boxes, and refuses another's invite or an unused one", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    const made = await link(backend, ana, ben);
    expect((await putCards(backend, ana, [{ to: ben, rev: 2, card: opaque(20) }])).status).toBe(200);
    expect(await allBoxes(backend)).toHaveLength(2);
    expect(pair(await undo(backend, ben, made))).toEqual(INVALID);
    expect(pair(await undo(backend, cy, made))).toEqual(INVALID);
    const unused = await invite(backend, ana);
    expect(pair(await undo(backend, ana, unused))).toEqual(INVALID);
    expect(pair(await undo(backend, ana, makeInvite(ana.account)))).toEqual(INVALID);
    expect((await undo(backend, ana, made)).status).toBe(200);
    expect([await allRows(backend), await allBoxes(backend)]).toEqual([[], []]);
  });
});

describe("list_redemptions (rule 231) and contact rows (rule 232)", () => {
  it("pages the invites the user used newest first, and the user's own rows by account id, and nothing of another's", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    const fromAna = await link(backend, ana, cy);
    backend.clock.now += 1000;
    const fromBen = await link(backend, ben, cy);
    const page = await read(backend, cy, "/v1/invites/redeemed?limit=1");
    expect(page.json).toEqual({ redemptions: [{ id: fromBen.path, inviter: ben.id, used: backend.clock.now }], next: fromBen.path });
    expect((await read(backend, cy, `/v1/invites/redeemed?after=${fromBen.path}`)).json).toEqual({
      redemptions: [{ id: fromAna.path, inviter: ana.id, used: backend.clock.now - 1000 }],
    });
    expect((await read(backend, ana, "/v1/invites/redeemed")).json).toEqual({ redemptions: [] });
    const sorted = [ana, ben].sort((a, b) => Buffer.compare(a.account, b.account));
    const contacts = await read(backend, cy, "/v1/contacts?limit=1");
    expect(contacts.json).toMatchObject({ contacts: [{ account: sorted[0]?.id }], next: sorted[0]?.id });
    expect((await read(backend, cy, `/v1/contacts?after=${sorted[0]?.id}`)).json).toMatchObject({ contacts: [{ account: sorted[1]?.id }] });
    expect((await read(backend, ana, "/v1/contacts")).json).toEqual({ contacts: [{ account: cy.id, made: backend.clock.now - 1000 }] });
  });

  it("delete_contact and put_block delete the user's own row alone: the other side reads the same cards from after 0, its row and the record as before", async () => {
    for (const how of ["remove", "block"] as const) {
      const backend = await started();
      const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
      await link(backend, ana, ben);
      const used = backend.clock.now;
      expect((await putCards(backend, ana, [{ to: ben, rev: 2, card: opaque(20) }])).status).toBe(200);
      const before = await Promise.all([
        read(backend, ben, "/v1/contact-cards?after=0"),
        read(backend, ben, "/v1/contacts"),
        read(backend, ben, `/v1/people/${ana.id}`),
      ]);
      const boxes = await allBoxes(backend);
      const removed =
        how === "remove" ? await write(backend, ana, "DELETE", `/v1/contacts/${ben.id}`) : await write(backend, ana, "PUT", `/v1/blocks/${ben.id}`);
      expect(pair(removed), how).toEqual(how === "remove" ? [200, {}] : [200, { account: ben.id, at: used }]);
      expect(await allRows(backend), how).toEqual([rowOf(ben, ana, used)]);
      // Both boxes stay: Ana's last card to Ben, which he goes on reading, and his to her, which she no longer reads.
      expect(await allBoxes(backend), how).toEqual(boxes);
      const after = await Promise.all([
        read(backend, ben, "/v1/contact-cards?after=0"),
        read(backend, ben, "/v1/contacts"),
        read(backend, ben, `/v1/people/${ana.id}`),
      ]);
      expect(after.map(pair), how).toEqual(before.map(pair));
      expect((await read(backend, ana, "/v1/contact-cards")).json, how).toEqual({ cards: [] });
      // Ana, holding no row, can't replace the card Ben reads.
      expect(pair(await putCards(backend, ana, [{ to: ben, rev: 3, card: opaque(20) }])), how).toEqual([
        200,
        { cards: [{ to: ben.id, code: "not_a_contact" }] },
      ]);
      if (how === "remove") {
        expect(pair(await write(backend, ana, "DELETE", `/v1/contacts/${ben.id}`))).toEqual([200, {}]);
      }
    }
  });

  it("delete_contact and put_block make the same statements whether or not the backend holds the account", async () => {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    expect((await read(backend, ana, "/v1/contacts")).status).toBe(200);
    for (const [method, path] of [
      ["DELETE", "/v1/contacts/"],
      ["PUT", "/v1/blocks/"],
    ] as const) {
      const held = await readsOf(() => write(backend, ana, method, `${path}${ben.id}`));
      const unknown = await readsOf(() => write(backend, ana, method, `${path}${encodeBase64url(randomBytes(32))}`));
      expect(held.answer[0]).toBe(200);
      expect(unknown.answer[0]).toBe(200);
      expect(unknown.reads, method).toBe(held.reads);
    }
  });
});

describe("contact cards (rule 233)", () => {
  it("stores a box only to an account a row names, keeps the highest rev, and serves it to its reader alone while the reader holds a row", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    await link(backend, ana, ben);
    const box = opaque(64);
    const stranger = encodeBase64url(randomBytes(32));
    expect(
      pair(
        await putCards(backend, ana, [
          { to: cy, rev: 3, card: box },
          { to: ben, rev: 3, card: box },
          { to: stranger, rev: 1, card: box },
        ]),
      ),
    ).toEqual([
      200,
      {
        cards: [
          { to: cy.id, code: "not_a_contact" },
          { to: ben.id, rev: 3 },
          { to: stranger, code: "not_a_contact" },
        ],
      },
    ]);
    expect(pair(await putCards(backend, ana, [{ to: ben, rev: 2, card: opaque(64) }]))).toEqual([200, { cards: [{ to: ben.id, rev: 3 }] }]);
    expect(pair(await putCards(backend, ana, [{ to: ben, rev: 3, card: opaque(64) }]))).toEqual([200, { cards: [{ to: ben.id, rev: 3 }] }]);
    const stored = backend.clock.now;
    // Ben's own counter: the first box stored for him, whatever Ana's counter holds.
    expect((await read(backend, ben, "/v1/contact-cards")).json).toEqual({ cards: [{ from: ana.id, rev: 3, card: box, stored, seq: 1 }] });
    expect((await read(backend, cy, "/v1/contact-cards")).json).toEqual({ cards: [] });
    expect((await read(backend, ana, "/v1/contact-cards")).json).toMatchObject({ cards: [{ from: ben.id, rev: 1 }] });
    // The writer deletes its row: its last box stays where the reader reads it, and the writer can't replace it.
    expect((await write(backend, ana, "DELETE", `/v1/contacts/${ben.id}`)).status).toBe(200);
    expect((await read(backend, ben, "/v1/contact-cards")).json).toEqual({ cards: [{ from: ana.id, rev: 3, card: box, stored, seq: 1 }] });
    expect(pair(await putCards(backend, ana, [{ to: ben, rev: 4, card: box }]))).toEqual([200, { cards: [{ to: ben.id, code: "not_a_contact" }] }]);
    // The reader deletes its own row: the box is never answered again, and nothing says so.
    expect((await write(backend, ben, "DELETE", `/v1/contacts/${ana.id}`)).status).toBe(200);
    expect((await read(backend, ben, "/v1/contact-cards")).json).toEqual({ cards: [] });
  });

  it("pages by the reader's seq, and boxes stored in one transaction or committed out of order are each read once", async () => {
    const backend = await started();
    const [ana, ben, cy, dee] = (await people(backend, "dev-a", "dev-b", "dev-c", "dev-d")) as [Person, Person, Person, Person];
    // Ana reads boxes from Ben, Cy and Dee: each redemption stores the redeemer's box to her.
    await link(backend, ana, ben);
    await link(backend, ana, cy);
    await link(backend, ana, dee);
    const first = await read(backend, ana, "/v1/contact-cards?limit=2");
    expect(boxesIn(first).map((card) => card.seq)).toEqual([1, 2]);
    expect(first.json?.next).toBe(2);
    // Two puts wait on Ana's row while the test holds it; whichever commits first, each takes the next seq when it commits.
    const held = await holding(backend, "SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [ana.user]);
    const fromBen = putCards(backend, ben, [{ to: ana, rev: 2, card: opaque(10) }]);
    const fromCy = putCards(backend, cy, [{ to: ana, rev: 2, card: opaque(10) }]);
    await waitersReach(backend, 2);
    const between = await read(backend, ana, `/v1/contact-cards?after=${String(first.json?.next)}`);
    expect(boxesIn(between).map((card) => card.seq)).toEqual([3]);
    await held.release();
    expect([(await fromBen).status, (await fromCy).status]).toEqual([200, 200]);
    const rest = boxesIn(await read(backend, ana, `/v1/contact-cards?after=${3}&limit=${100}`));
    expect(rest.map((card) => card.seq)).toEqual([4, 5]);
    expect(rest.map((card) => card.from).sort()).toEqual([ben.id, cy.id].sort());
    expect((await read(backend, ana, "/v1/contact-cards?after=5")).json).toEqual({ cards: [] });
    // One put to two readers, in one transaction: each reader reads it once, under its own counter.
    expect(
      (
        await putCards(backend, ana, [
          { to: ben, rev: 2, card: opaque(10) },
          { to: cy, rev: 2, card: opaque(10) },
        ])
      ).status,
    ).toBe(200);
    for (const reader of [ben, cy]) {
      expect((await read(backend, reader, "/v1/contact-cards")).json).toMatchObject({ cards: [{ from: ana.id, rev: 2, seq: 1 }] });
      expect((await read(backend, reader, "/v1/contact-cards?after=1")).json).toEqual({ cards: [] });
    }
  });

  it("takes 100 puts a UTC day, refuses the 101st with Retry-After until the next day", async () => {
    const backend = await started();
    let [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    await link(backend, ana, ben);
    for (let put = 1; put <= 100; put += 1) {
      expect((await putCards(backend, ana, [{ to: ben, rev: put + 1, card: opaque(8) }])).status).toBe(200);
    }
    const refused = await putCards(backend, ana, [{ to: ben, rev: 200, card: opaque(8) }]);
    expect(pair(refused)).toEqual([429, { error: "rate_limited" }]);
    const now = backend.clock.now;
    expect(Number(refused.headers["retry-after"])).toBe(Math.ceil((DAY_MS - (now % DAY_MS)) / 1000));
    [ana] = (await until(backend, now - (now % DAY_MS) + DAY_MS, ana)) as [Person];
    expect(pair(await putCards(backend, ana, [{ to: ben, rev: 200, card: opaque(8) }]))).toEqual([200, { cards: [{ to: ben.id, rev: 200 }] }]);
  });
});

describe("contact photos (rule 235)", () => {
  /** Two linked people, each of whom put the other a photo of `rev` 1. */
  async function shown(): Promise<{ backend: TestBackend; ana: Person; ben: Person; made: MadeInvite }> {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    const made = await link(backend, ana, ben);
    expect(pair(await putPhotos(backend, ana, [{ to: ben, rev: 1, photo: opaque(64) }]))).toEqual([200, { photos: [{ to: ben.id, rev: 1 }] }]);
    expect((await putPhotos(backend, ben, [{ to: ana, rev: 1, photo: opaque(64) }])).status).toBe(200);
    return { backend, ana, ben, made };
  }

  it("stores a box only to an account a row names; a box of the same rev replaces the one kept with a new seq, and a lower one changes nothing", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    await link(backend, ana, ben);
    const largest = opaque(16_896);
    const stranger = encodeBase64url(randomBytes(32));
    expect(
      pair(
        await putPhotos(backend, ana, [
          { to: cy, rev: 3, photo: opaque(64) },
          { to: ben, rev: 3, photo: largest },
          { to: stranger, rev: 1, photo: opaque(64) },
        ]),
      ),
    ).toEqual([
      200,
      {
        photos: [
          { to: cy.id, code: "not_a_contact" },
          { to: ben.id, rev: 3 },
          { to: stranger, code: "not_a_contact" },
        ],
      },
    ]);
    const stored = backend.clock.now;
    expect((await read(backend, ben, "/v1/contact-photos")).json).toEqual({ photos: [{ from: ana.id, rev: 3, photo: largest, stored, seq: 1 }] });
    expect(pair(await putPhotos(backend, ana, [{ to: ben, rev: 2, photo: opaque(64) }]))).toEqual([200, { photos: [{ to: ben.id, rev: 3 }] }]);
    expect((await read(backend, ben, "/v1/contact-photos?after=1")).json).toEqual({ photos: [] });
    const again = opaque(80);
    expect(pair(await putPhotos(backend, ana, [{ to: ben, rev: 3, photo: again }]))).toEqual([200, { photos: [{ to: ben.id, rev: 3 }] }]);
    expect((await read(backend, ben, "/v1/contact-photos?after=1")).json).toEqual({ photos: [{ from: ana.id, rev: 3, photo: again, stored, seq: 2 }] });
    expect((await read(backend, cy, "/v1/contact-photos")).json).toEqual({ photos: [] });
    expect((await read(backend, ana, "/v1/contact-photos")).json).toEqual({ photos: [] });
  });

  it("takes its seq from the counter cards take theirs from, so no number is given to both, and pages by it", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    // Each redemption stores a card to Ana: 1 and 2. Then a photo, a card, a photo.
    await link(backend, ana, ben);
    await link(backend, ana, cy);
    expect((await putPhotos(backend, ben, [{ to: ana, rev: 1, photo: opaque(8) }])).status).toBe(200);
    expect((await putCards(backend, cy, [{ to: ana, rev: 2, card: opaque(8) }])).status).toBe(200);
    expect((await putPhotos(backend, cy, [{ to: ana, rev: 1, photo: opaque(8) }])).status).toBe(200);
    expect(boxesIn(await read(backend, ana, "/v1/contact-cards")).map((card) => card.seq)).toEqual([1, 4]);
    const first = await read(backend, ana, "/v1/contact-photos?limit=1");
    expect(first.json).toMatchObject({ photos: [{ from: ben.id, seq: 3 }], next: 3 });
    const rest = await read(backend, ana, `/v1/contact-photos?after=${3}&limit=${1}`);
    expect(rest.json).toMatchObject({ photos: [{ from: cy.id, seq: 5 }] });
    expect(rest.json).not.toHaveProperty("next");
  });

  it("a removal and a block leave the other side's photo reads as they were, and the writer can put no newer one, its removal included", async () => {
    for (const how of ["remove", "block"] as const) {
      const { backend, ana, ben } = await shown();
      const before = pair(await read(backend, ben, "/v1/contact-photos?after=0"));
      const kept = await allPhotos(backend);
      const path = how === "remove" ? `/v1/contacts/${ben.id}` : `/v1/blocks/${ben.id}`;
      expect((await write(backend, ana, how === "remove" ? "DELETE" : "PUT", path)).status, how).toBe(200);
      expect(await allPhotos(backend), how).toEqual(kept);
      expect(pair(await read(backend, ben, "/v1/contact-photos?after=0")), how).toEqual(before);
      expect((await read(backend, ana, "/v1/contact-photos")).json, how).toEqual({ photos: [] });
      expect(pair(await putPhotos(backend, ana, [{ to: ben, rev: 2, photo: opaque(8) }])), how).toEqual([
        200,
        { photos: [{ to: ben.id, code: "not_a_contact" }] },
      ]);
      // Ben, who isn't told, still puts his: the answer says nothing of Ana's row.
      expect(pair(await putPhotos(backend, ben, [{ to: ana, rev: 2, photo: opaque(8) }])), how).toEqual([200, { photos: [{ to: ana.id, rev: 2 }] }]);
    }
  });

  it("is deleted both ways by Not them and by a new link between the two, and by no one else's", async () => {
    const undone = await shown();
    expect(await allPhotos(undone.backend)).toHaveLength(2);
    expect((await undo(undone.backend, undone.ana, undone.made)).status).toBe(200);
    expect(await allPhotos(undone.backend)).toEqual([]);

    const { backend, ana, ben } = await shown();
    const cy = await renewed(backend, await agreed(backend, "dev-c"));
    await link(backend, ana, cy);
    expect((await putPhotos(backend, cy, [{ to: ana, rev: 1, photo: opaque(8) }])).status).toBe(200);
    await link(backend, ben, ana);
    expect(await allPhotos(backend)).toEqual([boxOf(cy, ana, 1)]);
  });

  it("is deleted both ways by a purge, with the account's count of puts, and nothing between the others", async () => {
    const { backend, ana, ben } = await shown();
    const cy = await renewed(backend, await agreed(backend, "dev-c"));
    await link(backend, ben, cy);
    expect((await putPhotos(backend, cy, [{ to: ben, rev: 1, photo: opaque(8) }])).status).toBe(200);
    await deletionOf(backend, ana);
    expect((await backend.purge()).purged).toBe(1);
    expect(await allPhotos(backend)).toEqual([boxOf(cy, ben, 1)]);
    const counts = await backend.pool.query("SELECT user_id FROM api.contact_photo_puts");
    expect(counts.rows.map((row: { user_id: string }) => row.user_id).sort()).toEqual([ben.user, cy.user].sort());
    // Deleted by name, not left to the user row's cascade: the purge counts what it deletes, and these are in its lists.
    expect(USER_TABLES).toEqual(expect.arrayContaining(["contact_photos", "contact_photo_puts"]));
    const reader = await backend.pool.connect();
    try {
      expect(await deleteBoxesTo(reader, ben.user)).toBe(2);
    } finally {
      reader.release();
    }
    expect([await allPhotos(backend), await allBoxes(backend)]).toEqual([[], []]);
  });

  it("logs no box, size or rev of a put or a read", async () => {
    const { backend, ana, ben } = await shown();
    const photo = opaque(777);
    backend.logged.splice(0);
    expect((await putPhotos(backend, ana, [{ to: ben, rev: 4_194_301, photo }])).status).toBe(200);
    expect((await read(backend, ben, "/v1/contact-photos")).status).toBe(200);
    expect(backend.logged.length).toBeGreaterThanOrEqual(2);
    const lines = JSON.stringify(backend.logged);
    for (const kept of [photo, "777", "4194301", ben.id, ana.id]) {
      expect(lines).not.toContain(kept);
    }
  });

  it("takes 400 puts a UTC day, apart from the cards' 100, refuses the 401st with Retry-After until the next day", async () => {
    const { backend, ana, ben } = await shown();
    const day = backend.clock.now - (backend.clock.now % DAY_MS);
    await backend.pool.query("UPDATE api.contact_photo_puts SET n = 399 WHERE user_id = $1", [ana.user]);
    expect((await putPhotos(backend, ana, [{ to: ben, rev: 2, photo: opaque(8) }])).status).toBe(200);
    const refused = await putPhotos(backend, ana, [{ to: ben, rev: 3, photo: opaque(8) }]);
    expect(pair(refused)).toEqual([429, { error: "rate_limited" }]);
    expect(Number(refused.headers["retry-after"])).toBe(Math.ceil((day + DAY_MS - backend.clock.now) / 1000));
    expect((await putCards(backend, ana, [{ to: ben, rev: 2, card: opaque(8) }])).status).toBe(200);
    const [next] = (await until(backend, day + DAY_MS, ana)) as [Person];
    expect(pair(await putPhotos(backend, next, [{ to: ben, rev: 3, photo: opaque(8) }]))).toEqual([200, { photos: [{ to: ben.id, rev: 3 }] }]);
  });

  it("a photo put and a card put from different writers to the same two readers, in opposite orders and queued together, both end", async () => {
    const backend = await started();
    const [ana, ben, cy, dee] = (await people(backend, "dev-a", "dev-b", "dev-c", "dev-d")) as [Person, Person, Person, Person];
    for (const writer of [ana, ben]) {
      await link(backend, writer, cy);
      await link(backend, writer, dee);
    }
    const answers = await queuedBehind(backend, await holdingUsers(backend, [cy, dee]), [
      () =>
        putPhotos(backend, ana, [
          { to: cy, rev: 1, photo: opaque(8) },
          { to: dee, rev: 1, photo: opaque(8) },
        ]),
      () =>
        putCards(backend, ben, [
          { to: dee, rev: 2, card: opaque(8) },
          { to: cy, rev: 2, card: opaque(8) },
        ]),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(await allPhotos(backend)).toEqual([boxOf(ana, cy, 1), boxOf(ana, dee, 1)].sort());
  });
});

describe("get_person (rule 204, as 1.76 amends it)", () => {
  it("serves the record while either account holds a row naming the other, and person_unknown once both are gone", async () => {
    const backend = await started();
    const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
    expect(pair(await read(backend, ben, `/v1/people/${ana.id}`))).toEqual([404, { error: "person_unknown" }]);
    await link(backend, ana, ben);
    expect((await read(backend, ben, `/v1/people/${ana.id}`)).status).toBe(200);
    expect((await read(backend, ana, `/v1/people/${ben.id}`)).status).toBe(200);
    expect((await write(backend, ana, "DELETE", `/v1/contacts/${ben.id}`)).status).toBe(200);
    expect((await read(backend, ben, `/v1/people/${ana.id}`)).status).toBe(200);
    expect((await read(backend, ana, `/v1/people/${ben.id}`)).status).toBe(200);
    expect((await write(backend, ben, "DELETE", `/v1/contacts/${ana.id}`)).status).toBe(200);
    expect(pair(await read(backend, ben, `/v1/people/${ana.id}`))).toEqual([404, { error: "person_unknown" }]);
    expect(pair(await read(backend, ana, `/v1/people/${ben.id}`))).toEqual([404, { error: "person_unknown" }]);
  });
});

describe("the purge (rule 121, as 1.76 amends it)", () => {
  it("deletes the rows, the boxes and the invites of a purged account in both directions, and nothing between the others", async () => {
    const backend = await started();
    const [ana, ben, cy] = (await people(backend, "dev-a", "dev-b", "dev-c")) as [Person, Person, Person];
    const anaInvited = await link(backend, ana, ben);
    const benInvited = await link(backend, ben, ana);
    await link(backend, ben, cy);
    const used = backend.clock.now;
    expect((await putCards(backend, ana, [{ to: ben, rev: 2, card: opaque(8) }])).status).toBe(200);
    await deletionOf(backend, ana);
    expect((await backend.purge()).purged).toBe(1);
    expect(await allRows(backend)).toEqual([rowOf(ben, cy, used), rowOf(cy, ben, used)].sort());
    expect(await allBoxes(backend)).toEqual([boxOf(cy, ben, 1)]);
    const invites = await backend.pool.query("SELECT id FROM api.invites WHERE id = ANY($1::bytea[])", [[anaInvited.id, benInvited.id]]);
    expect(invites.rows).toEqual([]);
    // No row relates them any more: the purged account is unknown to Ben, as any unrelated one is (rule 204, step 2).
    expect(pair(await read(backend, ben, `/v1/people/${ana.id}`))).toEqual([404, { error: "person_unknown" }]);
  });
});

describe("rule 234: one order of locks", () => {
  it("refuses to take a row out of order: an invite row after a user row, or a lower user id after a higher", async () => {
    const backend = await started();
    const client = await backend.pool.connect();
    try {
      await client.query("BEGIN");
      const locks = new Locks(client);
      await locks.invites([new Uint8Array(16).fill(2)]);
      await expect(locks.invites([new Uint8Array(16).fill(1)])).rejects.toThrow("order of locks");
      await locks.users(["b".repeat(22)]);
      await expect(locks.invites([new Uint8Array(16).fill(3)])).rejects.toThrow("order of locks");
      await expect(locks.users(["a".repeat(22)])).rejects.toThrow("order of locks");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("a block and a redemption between the same two started together, in either order, end with the block held and no row of the blocker's", async () => {
    for (const blockFirst of [true, false]) {
      const backend = await started();
      const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
      const made = await invite(backend, ana);
      // The test holds both user rows; the first request queued takes them first once released.
      const ids = [ana.user, ben.user];
      const held = await holding(backend, 'SELECT 1 FROM api.users WHERE id = ANY($1::text[]) ORDER BY id COLLATE "C" FOR UPDATE', [ids]);
      const first = blockFirst ? write(backend, ana, "PUT", `/v1/blocks/${ben.id}`) : redeem(backend, ben, made);
      await waitersReach(backend, 1);
      const second = blockFirst ? redeem(backend, ben, made) : write(backend, ana, "PUT", `/v1/blocks/${ben.id}`);
      await waitersReach(backend, 2);
      await held.release();
      const [blocked, redeemed] = blockFirst ? [await first, await second] : [await second, await first];
      expect(blocked.status).toBe(200);
      const rows = await allRows(backend);
      expect(
        rows.some((row) => row.startsWith(`${ana.id}>`)),
        String(blockFirst),
      ).toBe(false);
      if (blockFirst) {
        expect(pair(redeemed)).toEqual(INVALID);
        expect(rows).toEqual([]);
      } else {
        expect(redeemed.status).toBe(200);
        expect(rows).toEqual([rowOf(ben, ana, backend.clock.now)]);
      }
      expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.blocks WHERE user_id = $1", [ana.user])).rows[0]?.n).toBe(1);
    }
  });

  it("two redemptions queued together on one account's row for its 5000th: one is taken, the other refused, as redeemer and as inviter", async () => {
    const backend = await started();
    const [ana, ben, cy, dee] = (await people(backend, "dev-a", "dev-b", "dev-c", "dev-d")) as [Person, Person, Person, Person];
    // Dee at 4999 redeems two invites, both waiting on her row until the test lets go of it.
    await fillRows(backend, dee, CONTACT_LIMITS.rows - 1);
    const fromAna = await invite(backend, ana);
    const fromBen = await invite(backend, ben);
    const answers = await queuedBehind(backend, await holdingUsers(backend, [dee]), [() => redeem(backend, dee, fromAna), () => redeem(backend, dee, fromBen)]);
    expect(answers.map(pair)).toEqual([
      [200, { id: fromAna.path, kind: "person", inviter: ana.id, used: backend.clock.now }],
      [409, { error: "too_many_contacts" }],
    ]);
    // Cy, an inviter at 4999, has two invites redeemed, both waiting on her row.
    await fillRows(backend, cy, CONTACT_LIMITS.rows - 1);
    const one = await invite(backend, cy);
    const two = await invite(backend, cy);
    const racing = await queuedBehind(backend, await holdingUsers(backend, [cy]), [() => redeem(backend, ana, one), () => redeem(backend, ben, two)]);
    expect(racing.map(pair)).toEqual([[200, { id: one.path, kind: "person", inviter: cy.id, used: backend.clock.now }], INVALID]);
    const counts = await backend.pool.query("SELECT user_id, count(*)::int AS n FROM api.contacts WHERE user_id = ANY($1::text[]) GROUP BY user_id", [
      [cy.user, dee.user],
    ]);
    expect(counts.rows.map((row) => row.n)).toEqual([CONTACT_LIMITS.rows, CONTACT_LIMITS.rows]);
  });

  it.each([
    ["inviter", "purge"],
    ["inviter", "redemption"],
    ["redeemer", "purge"],
    ["redeemer", "redemption"],
  ] as const)(
    "a purge of the %s and a redemption naming it, queued on its row with the %s first, end with no row naming the purged account",
    async (purged, first) => {
      const backend = await started();
      const [ana, ben] = (await people(backend, "dev-a", "dev-b")) as [Person, Person];
      const made = await invite(backend, ana);
      const gone = purged === "inviter" ? ana : ben;
      await deletionOf(backend, gone);
      let pass: Promise<{ readonly purged: number }> | undefined;
      const purge = () => {
        pass = backend.purge();
        return pass.then(() => ({ status: 0 }) as RawAnswer);
      };
      const redemption = () => redeem(backend, ben, made);
      const answers = await queuedBehind(backend, await holdingUsers(backend, [gone]), first === "purge" ? [purge, redemption] : [redemption, purge]);
      expect((await pass)?.purged).toBe(1);
      const answer = answers[first === "purge" ? 1 : 0] as RawAnswer;
      if (first === "purge") {
        // Step 1 committed first: refused, or, once step 3 took the redeemer, its user is gone.
        expect(purged === "inviter" ? [404] : [401, 404]).toContain(answer.status);
      } else {
        expect(answer.status).toBe(200);
      }
      const naming = await backend.pool.query(
        "SELECT count(*)::int AS n FROM api.contacts c JOIN api.users u ON u.id = c.user_id WHERE c.contact = $1 OR u.account = $1",
        [gone.account],
      );
      expect(naming.rows[0]?.n).toBe(0);
      expect(await allBoxes(backend)).toEqual([]);
      // The invite goes with its inviter, and with its redeemer once used; one the purged redeemer never used stays the inviter's.
      const kept = await backend.pool.query("SELECT count(*)::int AS n FROM api.invites WHERE id = $1 AND (user_id = $2 OR used_by = $3)", [
        made.id,
        gone.user,
        gone.account,
      ]);
      expect(kept.rows[0]?.n).toBe(0);
    },
  );

  it("two card puts from different writers to the same two readers, in opposite orders and queued together, both end with no wait in a circle", async () => {
    const backend = await started();
    const [ana, ben, cy, dee] = (await people(backend, "dev-a", "dev-b", "dev-c", "dev-d")) as [Person, Person, Person, Person];
    for (const [writer, reader] of [
      [ana, cy],
      [ana, dee],
      [ben, cy],
      [ben, dee],
    ] as const) {
      await link(backend, writer, reader);
    }
    // Both readers' rows held: each put waits on one of them, then both go at once. Taken in the order sent, they would cross.
    const answers = await queuedBehind(backend, await holdingUsers(backend, [cy, dee]), [
      () =>
        putCards(backend, ana, [
          { to: cy, rev: 2, card: opaque(8) },
          { to: dee, rev: 2, card: opaque(8) },
        ]),
      () =>
        putCards(backend, ben, [
          { to: dee, rev: 2, card: opaque(8) },
          { to: cy, rev: 2, card: opaque(8) },
        ]),
    ]);
    expect(answers.map(pair)).toEqual([
      [
        200,
        {
          cards: [
            { to: cy.id, rev: 2 },
            { to: dee.id, rev: 2 },
          ],
        },
      ],
      [
        200,
        {
          cards: [
            { to: dee.id, rev: 2 },
            { to: cy.id, rev: 2 },
          ],
        },
      ],
    ]);
    expect(START).toBeLessThan(backend.clock.now);
  });
});
