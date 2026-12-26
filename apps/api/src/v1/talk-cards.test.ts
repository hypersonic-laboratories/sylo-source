// Talk cards at the backend (backend API rules 236, 237 and 239, and rules 121 and 207 as change `chats` amends them), against the real
// backend and its real Postgres with the fake core's heads, statements and cards: the order of `put_talk_card`'s checks and its codes, one
// card for each number whatever two phones send, whom a card is served to and that nothing about a home, a block, a removal or a restriction
// changes it, what a person's own object is told, and what a rotation, the sweep and the purge take. The real core's word on real cards is in
// talk-cards-core.test.ts. The backend reads no loop mode: lab and the default mode take every request here the same way. Every account is a
// fake head's id: no real person's.
import { CONTACT_LIMITS, PERSON_LIMITS, responseSchemas } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { sweepPeople } from "../backend.ts";
import { bearer, devSignIn, emailSignIn, json, type RawAnswer, type SignedIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import { type FakeHead, type FakeTalkCard, fakeHead, fakeHeadId, fakeStatement, fakeStatementId, fakeTalkCard } from "../test/fake-core.ts";
import { appWrite, deviceId, serviceRequest } from "../test/fake-requests.ts";
import { type MadeInvite, makeInvite } from "../test/invites.ts";
import { rowsOf } from "../test/people.ts";

const PHONE = deviceId(1);
const MULTIPLAYER = "2026-11-01";
const DAY_MS = 86_400_000;
const NAMES = ["dev-a", "dev-b", "dev-c"];

const backends: TestBackend[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: NAMES, multiplayerTerms: MULTIPLAYER, ...options });
  backends.push(backend);
  return backend;
}

/** A person with an account, and the chain and the line the backend holds of it. */
interface Owner {
  readonly backend: TestBackend;
  readonly name: string;
  who: SignedIn;
  readonly id: string;
  readonly account: Uint8Array;
  readonly heads: Uint8Array[];
  line: Uint8Array[];
}

async function bare(backend: TestBackend, name: string, signedIn?: SignedIn): Promise<Owner> {
  const who = signedIn ?? (await devSignIn(backend, name));
  const genesis = fakeHead({ seq: 0, devices: [PHONE], biometric: true, salt: name });
  const account = fakeHeadId(genesis);
  const person: Owner = { backend, name, who, id: encodeBase64url(account), account, heads: [], line: [] };
  await post(person, genesis);
  return person;
}

/** A person with an account and a line, which a talk card needs. */
async function owner(backend: TestBackend, name: string, signedIn?: SignedIn): Promise<Owner> {
  const person = await bare(backend, name, signedIn);
  await begin(person);
  return person;
}

/** Begins the person's line, or starts it over, with a first statement signed now. */
async function begin(person: Owner): Promise<void> {
  const rotated = person.heads.findLastIndex((head, seq) => seq === 0 || new TextDecoder().decode(head).includes('"kind":"rotation"'));
  const statement = fakeStatement({ account: person.id, n: 0, step: "first", seq: rotated, at: person.backend.clock.now });
  expect((await write(person, "PUT", "/v1/people/line", { statement: encodeBase64url(statement) })).status).toBe(200);
  person.line = [statement];
}

async function post(person: Owner, head: Uint8Array, line?: Uint8Array): Promise<void> {
  const body = { head: encodeBase64url(head), ...(line === undefined ? {} : { line: encodeBase64url(line) }) };
  const answer = await person.backend.send(json("POST", "/v1/bundle", body, [bearer(person.who.token)]));
  expect([answer.status, answer.json?.error, answer.json?.detail]).toEqual([200, undefined, undefined]);
  person.heads.push(head);
}

/** Posts the next head, with the statement that states it when it rotates. */
async function next(person: Owner, more: Partial<FakeHead> = {}): Promise<void> {
  const prev = encodeBase64url(fakeHeadId(person.heads.at(-1) ?? new Uint8Array()));
  const seq = person.heads.length;
  const head = fakeHead({ seq, devices: [PHONE], prev, ...more });
  if (more.kind !== "rotation") {
    return post(person, head);
  }
  const tip = encodeBase64url(fakeStatementId(person.line.at(-1) ?? new Uint8Array()));
  const handoff = fakeStatement({ account: person.id, n: person.line.length, step: "rotate", seq, at: person.backend.clock.now, prev: tip });
  await post(person, head, handoff);
  person.line.push(handoff);
}

const rotate = (person: Owner) => next(person, { kind: "rotation" });

function write(person: Owner, method: string, target: string, body?: unknown): Promise<RawAnswer> {
  const request = body === undefined ? { method, target } : json(method, target, body);
  return person.backend.send(appWrite(person.backend, person.who.token, PHONE, request));
}

const talk = (person: Owner, n: number, more: Partial<FakeTalkCard> = {}): Uint8Array => fakeTalkCard({ account: person.id, n, ...more });
const put = (person: Owner, card: Uint8Array): Promise<RawAnswer> => write(person, "PUT", "/v1/people/talk-card", { card: encodeBase64url(card) });
const record = (asker: Owner, account: string): Promise<RawAnswer> =>
  asker.backend.send({ method: "GET", target: `/v1/people/${account}`, headers: [bearer(asker.who.token)] });
const self = (person: Owner): Promise<RawAnswer> =>
  person.backend.send(serviceRequest(person.backend, { method: "GET", target: "/v1/people/self", account: person.account }));

const answered = (answer: RawAnswer) => [answer.status, answer.json];
const refused = (detail: string) => [400, { error: "card_refused", detail }];
/** What a person's own object is told of the line the test holds: its statement 0's id, and its newest statement's number and id. */
const lineEnds = (person: Owner) => ({
  first: encodeBase64url(fakeStatementId(person.line[0] ?? new Uint8Array())),
  tip: { n: person.line.length - 1, id: encodeBase64url(fakeStatementId(person.line.at(-1) ?? new Uint8Array())) },
});
/** What a record says of a talk card, and what one says that holds none. */
const talkIn = (answer: RawAnswer) => [answer.status, answer.json?.talk, answer.json?.talk_at];
const served = (card: Uint8Array, at: number) => [200, encodeBase64url(card), at];
const NONE = [200, undefined, undefined];

async function stored(person: Owner): Promise<Record<string, unknown>[]> {
  const { rows } = await person.backend.pool.query("SELECT rotations, n, card, stored, replaced FROM api.talk_cards WHERE user_id = $1 ORDER BY rotations, n", [
    person.who.user,
  ]);
  return rows;
}

/**
 * Holds the person's row as another request would, starts each request once the one before waits for it, then lets go: they are in flight
 * together for certain, and take the row in this order. `meanwhile` runs as they do.
 */
async function queued(person: Owner, starts: readonly (() => Promise<unknown>)[], meanwhile: () => Promise<RawAnswer>): Promise<RawAnswer> {
  const { pool } = person.backend;
  const client = await pool.connect();
  const running: Promise<unknown>[] = [];
  try {
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [person.who.user]);
    for (const start of starts) {
      running.push(start());
      await vi.waitFor(
        async () => {
          const { rows } = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()");
          expect(rows[0]?.n).toBe(running.length);
        },
        { timeout: 10_000, interval: 5 },
      );
    }
  } finally {
    await client.query("COMMIT");
    client.release();
  }
  const [answer] = await Promise.all([meanwhile(), ...running]);
  return answer;
}

/**
 * Asks what the person's own object asks, with `between` run whole just before the handler's read numbered `at` goes out, its first being
 * the blocks. Answers what it was told, and whether the handler made that many reads.
 */
async function selfAround(person: Owner, at: number, between: () => Promise<void>): Promise<{ readonly answer: RawAnswer; readonly reached: boolean }> {
  type Query = (this: pg.Client, ...args: unknown[]) => unknown;
  const real = pg.Client.prototype.query as unknown as Query;
  let reads = -1;
  let own = true;
  let reached = false;
  const spy = vi.spyOn(pg.Client.prototype, "query") as unknown as { mockImplementation(query: Query): void; mockRestore(): void };
  spy.mockImplementation(function query(...args) {
    const text = String(args[0]);
    if (!own || !text.startsWith("SELECT") || (reads < 0 && !text.includes("api.blocks"))) {
      return real.apply(this, args);
    }
    reads += 1;
    if (reads !== at) {
      return real.apply(this, args);
    }
    reached = true;
    own = false;
    return between().then(() => {
      own = true;
      return real.apply(this, args);
    });
  });
  try {
    return { answer: await self(person), reached };
  } finally {
    spy.mockRestore();
  }
}

/** Two people a redemption linked, each with the terms and a line. */
async function linked(backend: TestBackend): Promise<{ readonly ana: Owner; readonly ben: Owner; readonly made: MadeInvite }> {
  const ana = await owner(backend, "dev-a");
  const ben = await owner(backend, "dev-b");
  for (const each of [ana, ben]) {
    expect((await write(each, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
  }
  const made = await invite(ana);
  expect((await write(ben, "POST", `/v1/invites/${made.path}/redemption`, made.redemption)).status).toBe(200);
  return { ana, ben, made };
}

async function invite(person: Owner): Promise<MadeInvite> {
  const made = makeInvite(person.account);
  expect((await write(person, "POST", "/v1/invites", made.body)).status).toBe(200);
  return made;
}

describe("put_talk_card (rule 236)", () => {
  it("stores the first card, numbered 1, and the next, each answered with its rotations, its number and when", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const [one, two] = [talk(ana, 1), talk(ana, 2)];
    const answer = await put(ana, one);
    expect(answered(answer)).toEqual([200, { rotations: 0, n: 1, at: START }]);
    expect(responseSchemas.put_talk_card.safeParse(answer.json).success).toBe(true);
    backend.clock.now += 4000;
    expect(answered(await put(ana, two))).toEqual([200, { rotations: 0, n: 2, at: START + 4000 }]);
    expect(await stored(ana)).toEqual([
      { rotations: 0, n: 1, card: Buffer.from(one), stored: START, replaced: START + 4000 },
      { rotations: 0, n: 2, card: Buffer.from(two), stored: START + 4000, replaced: null },
    ]);
  });

  it("takes a request proof, and needs the user's account", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const body = { card: encodeBase64url(talk(ana, 1)) };
    expect(answered(await backend.send(json("PUT", "/v1/people/talk-card", body, [bearer(ana.who.token)])))).toEqual([401, { error: "proof_required" }]);
    const nobody = await devSignIn(backend, "dev-b");
    const early = await backend.send(appWrite(backend, nobody.token, PHONE, json("PUT", "/v1/people/talk-card", body)));
    expect(answered(early)).toEqual([409, { error: "no_bundle" }]);
  });

  it("keeps the first card of a number: the same bytes again are answered as held, another phone's are card_taken, and nothing changes", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const mine = talk(ana, 1, { salt: "one phone" });
    await put(ana, mine);
    const before = await stored(ana);
    backend.clock.now += 9000;
    expect(answered(await put(ana, mine))).toEqual([200, { rotations: 0, n: 1, at: START }]);
    expect(answered(await put(ana, talk(ana, 1, { salt: "another phone" })))).toEqual(refused("card_taken"));
    expect(await stored(ana)).toEqual(before);
    // The phone that lost reads whose card was taken from the account's own record.
    expect(talkIn(await record(ana, ana.id))).toEqual(served(mine, START));
  });

  it("stores one of two cards of one number sent at once, and tells the other card_taken", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const answers = await Promise.all([put(ana, talk(ana, 1, { salt: "one phone" })), put(ana, talk(ana, 1, { salt: "another phone" }))]);
    expect(answers.map((each) => each.status).sort()).toEqual([200, 400]);
    expect(answers.map((each) => each.json?.detail).filter((detail) => detail !== undefined)).toEqual(["card_taken"]);
    expect(await stored(ana)).toHaveLength(1);
  });

  it("refuses a number behind the held one as stale_card, whatever its bytes, and one that skips a number as not_next, the first card's too", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    expect(answered(await put(ana, talk(ana, 2)))).toEqual(refused("not_next"));
    expect(await stored(ana)).toEqual([]);
    await put(ana, talk(ana, 1));
    expect(answered(await put(ana, talk(ana, 3)))).toEqual(refused("not_next"));
    await put(ana, talk(ana, 2));
    expect(answered(await put(ana, talk(ana, 1)))).toEqual(refused("stale_card"));
    expect(answered(await put(ana, talk(ana, 1, { salt: "other bytes" })))).toEqual(refused("stale_card"));
    expect(answered(await put(ana, talk(ana, 4)))).toEqual(refused("not_next"));
    expect((await stored(ana)).map((each) => each.n)).toEqual([1, 2]);
  });

  it("refuses, each with the core's code, bytes that are no card, another account's, a key that is none, a bad signature and another count of rotations", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    const cases: [Uint8Array, string][] = [
      [new TextEncoder().encode("no card"), "malformed"],
      [talk(ben, 1), "wrong_account"],
      [talk(ana, 1, { refuse: "invalid_key" }), "invalid_key"],
      [talk(ana, 1, { refuse: "bad_signature" }), "bad_signature"],
      [talk(ana, 1, { rotations: 1, signed: 0 }), "stale_card"],
    ];
    for (const [bytes, detail] of cases) {
      expect(answered(await put(ana, bytes)), detail).toEqual(refused(detail));
    }
    expect(await stored(ana)).toEqual([]);
  });

  it("checks in the rule's order: the day's count, the line, the card itself, the number held, then the next number", async () => {
    const backend = await started();
    const ana = await bare(backend, "dev-a");
    const [broken, gap] = [talk(ana, 9, { refuse: "bad_signature" }), talk(ana, 9)];
    // No line: told before the card is looked at.
    expect(answered(await put(ana, broken))).toEqual(refused("no_line"));
    await begin(ana);
    expect(answered(await put(ana, broken))).toEqual(refused("bad_signature"));
    expect(answered(await put(ana, gap))).toEqual(refused("not_next"));
    for (let n = 1; n <= PERSON_LIMITS.talkCardsPerDay; n += 1) {
      expect((await put(ana, talk(ana, n))).status, String(n)).toBe(200);
    }
    // The day's 20 are told first: before a line that is gone, a bad card, the held card again and a gap.
    await backend.pool.query("DELETE FROM api.peer_lines WHERE user_id = $1", [ana.who.user]);
    for (const card of [broken, gap, talk(ana, PERSON_LIMITS.talkCardsPerDay), talk(ana, PERSON_LIMITS.talkCardsPerDay + 1)]) {
      expect(answered(await put(ana, card))).toEqual([429, { error: "rate_limited" }]);
    }
  });

  it("counts the cards stored this UTC day alone, not the refused and the repeated, and goes on when the day turns", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    for (let n = 1; n <= PERSON_LIMITS.talkCardsPerDay; n += 1) {
      expect((await put(ana, talk(ana, n))).status).toBe(200);
      expect((await put(ana, talk(ana, n))).status === 200).toBe(n < PERSON_LIMITS.talkCardsPerDay);
    }
    backend.clock.now = START - (START % DAY_MS) + DAY_MS - 1;
    ana.who = await devSignIn(backend, "dev-a");
    expect((await put(ana, talk(ana, 21))).status).toBe(429);
    backend.clock.now += 1;
    expect(answered(await put(ana, talk(ana, 21)))).toEqual([200, { rotations: 0, n: 21, at: backend.clock.now }]);
  });

  it("counts again from 1 under a new identity, whatever the replaced one used up, and refuses the replaced one's cards as old_identity", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    for (let n = 1; n <= PERSON_LIMITS.talkCardsPerDay; n += 1) {
      await put(ana, talk(ana, n));
    }
    expect((await put(ana, talk(ana, 21))).status).toBe(429);
    await rotate(ana);
    expect(answered(await put(ana, talk(ana, 21)))).toEqual(refused("old_identity"));
    expect(answered(await put(ana, talk(ana, 21, { rotations: 1, signed: 0 })))).toEqual(refused("old_identity"));
    expect(answered(await put(ana, talk(ana, 21, { rotations: 1 })))).toEqual(refused("not_next"));
    expect(answered(await put(ana, talk(ana, 1, { rotations: 1 })))).toEqual([200, { rotations: 1, n: 1, at: START }]);
    expect(await stored(ana)).toHaveLength(21);
  });

  it("is an app's alone: the edge, the key-release Worker and the review page put none", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const body = JSON.stringify({ card: encodeBase64url(talk(ana, 1)) });
    for (const key of ["edge-1", "keyrelease-1", "review"]) {
      const answer = await backend.send(serviceRequest(backend, { method: "PUT", target: "/v1/people/talk-card", account: ana.account, body, key }));
      expect(answered(answer), key).toEqual([403, { error: "caller_not_allowed" }]);
    }
  });

  it.each(["production", "standalone"] as const)(
    "is closed on a %s deployment, before the day's count, the line and the card are looked at",
    async (deployment) => {
      const backend = await started({ deployment });
      // Neither takes a dev sign-in: its people sign in by email.
      const ana = await bare(backend, "dev-a", await emailSignIn(backend, "ana@example.com"));
      expect(answered(await put(ana, new TextEncoder().encode("no card")))).toEqual(refused("closed"));
      await begin(ana);
      expect(answered(await put(ana, talk(ana, 1)))).toEqual(refused("closed"));
      expect(await stored(ana)).toEqual([]);
      expect(talkIn(await record(ana, ana.id))).toEqual(NONE);
    },
  );

  it("names no card in what the backend logs", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    const card = talk(ana, 1);
    await put(ana, card);
    await put(ana, talk(ana, 1, { salt: "another phone" }));
    await record(ben, ana.id);
    await self(ana);
    const lines = JSON.stringify(backend.logged);
    expect(lines).toContain("put_talk_card");
    for (const secret of [encodeBase64url(card), ana.id, ben.id]) {
      expect(lines).not.toContain(secret);
    }
  });
});

describe("the talk card in a person's record (rule 237)", () => {
  it("serves the newest card and when it was stored to the account itself and to a contact, and to nobody else", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    const cat = await owner(backend, "dev-c");
    expect(talkIn(await record(ben, ana.id))).toEqual(NONE);
    await put(ana, talk(ana, 1));
    backend.clock.now += 1000;
    const newest = talk(ana, 2);
    await put(ana, newest);
    for (const asker of [ana, ben]) {
      const answer = await record(asker, ana.id);
      expect(talkIn(answer)).toEqual(served(newest, START + 1000));
      expect(responseSchemas.get_person.safeParse(answer.json).success).toBe(true);
    }
    expect(talkIn(await record(ana, ben.id))).toEqual(NONE);
    expect(answered(await record(cat, ana.id))).toEqual([404, { error: "person_unknown" }]);
  });

  it("is read by a build from before change chats as it read the record then: its shape takes members it doesn't know", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    await put(ana, talk(ana, 1));
    // `get_person`'s answer as such a build parses it, frozen here as it was before the change: loose, and with no talk card.
    const name = z.string().regex(/^[A-Za-z0-9_-]+$/);
    const before = z.looseObject({
      account: name.length(43),
      first: name.exactOptional(),
      line: z.array(name).max(PERSON_LIMITS.page).exactOptional(),
      more: z.literal(true).exactOptional(),
      card: name.exactOptional(),
      at: z.int().min(0).exactOptional(),
    });
    for (const asker of [ana, ben]) {
      const answer = await record(asker, ana.id);
      expect(talkIn(answer)).toEqual(served(talk(ana, 1), START));
      expect(before.safeParse(answer.json).success).toBe(true);
    }
  });

  it("serves the edge the card of a contact of the account it names", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    await put(ana, talk(ana, 1));
    const answer = await backend.send(serviceRequest(backend, { method: "GET", target: `/v1/people/${ana.id}`, account: ben.account }));
    expect(talkIn(answer)).toEqual(served(talk(ana, 1), START));
  });

  it("serves the same card whether or not the newest head names a home, takes one there, and is changed by no block, removal or restriction", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    await put(ana, talk(ana, 1));
    const expected = served(talk(ana, 1), START);
    await next(ana, { home: PHONE });
    expect(talkIn(await record(ana, ana.id))).toEqual(expected);
    expect(talkIn(await record(ben, ana.id))).toEqual(expected);
    // A phone brings its keys up to date while its Sylo is on a computer.
    expect((await put(ana, talk(ana, 2))).status).toBe(200);
    const second = served(talk(ana, 2), START);
    await next(ana);
    expect(talkIn(await record(ben, ana.id))).toEqual(second);
    expect((await write(ana, "PUT", `/v1/blocks/${ben.id}`)).status).toBe(200);
    expect(talkIn(await record(ben, ana.id))).toEqual(second);
    await backend.pool.query("INSERT INTO api.restrictions (user_id, reason, at) VALUES ($1, 'spam', $2)", [ana.who.user, backend.clock.now]);
    expect(talkIn(await record(ben, ana.id))).toEqual(second);
    expect((await write(ana, "DELETE", `/v1/contacts/${ben.id}`)).status).toBe(200);
    expect(talkIn(await record(ana, ana.id))).toEqual(second);
  });

  it("serves none from a rotation on, until the new identity's first card, and keeps the replaced one out of every answer", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    const old = talk(ana, 1);
    await put(ana, old);
    backend.clock.now += 5000;
    await rotate(ana);
    expect(await stored(ana)).toMatchObject([{ rotations: 0, n: 1, replaced: START + 5000 }]);
    for (const asker of [ana, ben]) {
      expect(talkIn(await record(asker, ana.id))).toEqual(NONE);
    }
    const fresh = talk(ana, 1, { rotations: 1 });
    await put(ana, fresh);
    expect(talkIn(await record(ben, ana.id))).toEqual(served(fresh, START + 5000));
  });

  it("leaves no card of the replaced identity to be served, whichever of two cards and a rotation in flight together is first", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    const orders = [
      { order: ["one", "other", "rotation"], says: { one: 200, other: "card_taken" }, kept: 2 },
      { order: ["one", "rotation", "other"], says: { one: 200, other: "old_identity" }, kept: 2 },
      { order: ["rotation", "one", "other"], says: { one: "old_identity", other: "old_identity" }, kept: 1 },
    ] as const;
    for (const [rotations, { order, says, kept }] of orders.entries()) {
      const held = talk(ana, 1, { rotations });
      const cards = { one: talk(ana, 2, { rotations, salt: "one" }), other: talk(ana, 2, { rotations, salt: "other" }) };
      expect((await put(ana, held)).status).toBe(200);
      const said: Record<string, unknown> = {};
      const starts = order.map((name) => async () => {
        if (name === "rotation") {
          return rotate(ana);
        }
        const answer = await put(ana, cards[name]);
        said[name] = answer.json?.detail ?? answer.status;
      });
      const during = await queued(ana, starts, () => record(ben, ana.id));
      expect(said, order.join()).toEqual(says);
      // A read as they run is of one moment: the card held before, the one that came first, or none.
      expect([encodeBase64url(held), encodeBase64url(cards.one), undefined]).toContain(during.json?.talk);
      expect(talkIn(await record(ben, ana.id))).toEqual(NONE);
      const old = (await stored(ana)).filter((each) => each.rotations === rotations);
      expect(old.map((each) => [each.n, each.replaced === null])).toEqual(
        kept === 2
          ? [
              [1, false],
              [2, false],
            ]
          : [[1, false]],
      );
    }
  });

  it("keeps the card through a line started over: the identity that signed it is the same", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await put(ana, talk(ana, 1));
    backend.clock.now += 1000;
    await begin(ana);
    expect(talkIn(await record(ana, ana.id))).toEqual(served(talk(ana, 1), START));
  });

  it("is never in what a look at an invite answers (rule 229)", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    for (const each of [ana, ben]) {
      await write(each, "PUT", "/v1/terms", { version: MULTIPLAYER });
    }
    await put(ana, talk(ana, 1));
    const made = await invite(ana);
    const look = await backend.send(json("POST", `/v1/invites/${made.path}/peek`, made.peek, [bearer(ben.who.token)]));
    expect(look.status).toBe(200);
    expect(Object.keys((look.json as { person: Record<string, unknown> }).person).sort()).toEqual(["first", "line"]);
    expect(Object.keys(look.json ?? {})).not.toContain("talk");
  });
});

describe("what a person's own object is told (rules 207 and 239)", () => {
  it("names the accounts of its contact rows, in order, its line's statement 0 and its newest statement", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    const cat = await bare(backend, "dev-c");
    const answer = await self(ana);
    expect(answered(answer)).toEqual([
      200,
      {
        blocks: [],
        restricted: false,
        terms_ok: true,
        contacts: [ben.id],
        ...lineEnds(ana),
      },
    ]);
    expect(responseSchemas.get_people_self.safeParse(answer.json).success).toBe(true);
    // An account with no row and no line: an empty list, and neither `first` nor `tip`.
    expect((await self(cat)).json).toEqual({ blocks: [], restricted: false, terms_ok: false, contacts: [] });
    const others = [new Uint8Array(32).fill(0xfe), new Uint8Array(32).fill(1), new Uint8Array(32).fill(0x80)];
    for (const contact of others) {
      await backend.pool.query("INSERT INTO api.contacts (user_id, contact, made) VALUES ($1, $2, 0)", [ana.who.user, contact]);
    }
    const sorted = [...others, ben.account].sort((a, b) => Buffer.compare(a, b)).map((each) => encodeBase64url(each));
    expect((await self(ana)).json?.contacts).toEqual(sorted);
  });

  it("follows its own rows alone: a removal or a block takes the name from the list of who made it, and leaves the other's", async () => {
    const backend = await started();
    const { ana, ben } = await linked(backend);
    await write(ana, "DELETE", `/v1/contacts/${ben.id}`);
    expect((await self(ana)).json).toMatchObject({ blocks: [], contacts: [] });
    expect((await self(ben)).json).toMatchObject({ blocks: [], contacts: [ana.id] });
    await write(ben, "PUT", `/v1/blocks/${ana.id}`);
    expect((await self(ben)).json).toMatchObject({ blocks: [ana.id], contacts: [] });
    expect((await self(ana)).json).toMatchObject({ blocks: [], contacts: [] });
  });

  it("answers the newest statement as heads bring theirs, with the same first, and both anew once the line is started over", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const old = lineEnds(ana);
    expect((await self(ana)).json).toMatchObject({ first: old.first, tip: { n: 0, id: old.first } });
    await rotate(ana);
    // A head that needs no statement moves nothing.
    await next(ana);
    await rotate(ana);
    const moved = lineEnds(ana);
    expect(moved).toMatchObject({ first: old.first, tip: { n: 2 } });
    const answer = await self(ana);
    expect(answer.json).toMatchObject(moved);
    expect(responseSchemas.get_people_self.safeParse(answer.json).success).toBe(true);
    backend.clock.now += 1000;
    await begin(ana);
    const { first, tip } = (await self(ana)).json ?? {};
    expect({ first, tip }).toEqual(lineEnds(ana));
    expect(first).not.toBe(old.first);
  });

  it("answers first and tip as of one moment, whichever of its reads a statement or a line started over is stored before", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    let reads = 0;
    for (const store of [rotate, begin]) {
      for (let at = 0, more = true; more; at += 1) {
        backend.clock.now += 1;
        const before = lineEnds(ana);
        const { answer, reached } = await selfAround(ana, at, () => store(ana));
        // The snapshot is taken by the first read: what is stored before it is told, and what is stored after it isn't.
        const { first, tip } = answer.json ?? {};
        expect({ first, tip }, `${store.name} before read ${at}`).toEqual(at === 0 ? lineEnds(ana) : before);
        more = reached;
        reads = Math.max(reads, at);
      }
    }
    expect(reads).toBeGreaterThan(3);
  });

  it("answers at most the 5000 rows an account holds", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await backend.pool.query(
      "INSERT INTO api.contacts (user_id, contact, made) SELECT $1, decode(md5(n::text) || md5('x' || n::text), 'hex'), 0 FROM generate_series(1, $2) AS n",
      [ana.who.user, CONTACT_LIMITS.rows],
    );
    const answer = await self(ana);
    expect(answer.json?.contacts).toHaveLength(CONTACT_LIMITS.rows);
    expect(responseSchemas.get_people_self.safeParse(answer.json).success).toBe(true);
  });
});

describe("what takes a talk card", () => {
  it("deletes a replaced card 90 days after it was replaced, by the next card or by a rotation, and never the newest", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await put(ana, talk(ana, 1));
    backend.clock.now += 1000;
    await put(ana, talk(ana, 2));
    backend.clock.now += 1000;
    await rotate(ana);
    await put(ana, talk(ana, 1, { rotations: 1 }));
    expect(await sweepPeople(backend.pool, START + 1000 + PERSON_LIMITS.keptMs - 1)).toBe(0);
    expect(await sweepPeople(backend.pool, START + 1000 + PERSON_LIMITS.keptMs)).toBe(1);
    expect(await sweepPeople(backend.pool, START + 2000 + PERSON_LIMITS.keptMs)).toBe(1);
    expect(await sweepPeople(backend.pool, START + 10 * PERSON_LIMITS.keptMs)).toBe(0);
    expect(await stored(ana)).toMatchObject([{ rotations: 1, n: 1, replaced: null }]);
  });

  it("goes with the account: the purge takes every talk card, the replaced ones too, and leaves another account's", async () => {
    const backend = await started({ deletionWaitMs: 60_000 });
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    await put(ana, talk(ana, 1));
    await put(ana, talk(ana, 2));
    await put(ben, talk(ben, 1));
    expect(await rowsOf(backend, "talk_cards", ana.who.user)).toBe(2);
    expect((await backend.send(appWrite(backend, ana.who.token, PHONE, { method: "POST", target: "/v1/deletion" }, { role: "biometric" }))).status).toBe(200);
    backend.clock.now += 60_000;
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    expect(await rowsOf(backend, "talk_cards", ana.who.user)).toBe(0);
    expect(await rowsOf(backend, "talk_cards", ben.who.user)).toBe(1);
  });
});
