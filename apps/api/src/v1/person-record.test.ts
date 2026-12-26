// The person record at the backend (rules 203 to 207 and 209, and rules 22 and 121 as 1.54 amends them), against the real backend with the
// fake core's cards and line statements: the order of each route's checks, what is stored and replaced, a head and its statement taken
// together or not at all, who is served a record, and what the purge and the sweep remove. The fake core says what the chain's own checks
// answer; the real core's word on real objects is in person-record-core.test.ts. The backend runs no loop mode: lab and the default mode take
// every request here the same way, and nothing is relaxed in lab. Every account is a fake head's id: no real person's.
import { INVITE_LIMITS, PERSON_LIMITS, responseSchemas } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { sweepPeople } from "../backend.ts";
import { bearer, devSignIn, emailSignIn, json, type RawAnswer, type SignedIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import {
  FAKE_SCOPES,
  type FakeCard,
  FakeCore,
  type FakeHead,
  type FakeStatement,
  fakeCard,
  fakeCardKey,
  fakeHead,
  fakeHeadId,
  fakeIdentity,
  fakeStatement,
  fakeStatementId,
} from "../test/fake-core.ts";
import { appWrite, deviceId, serviceRequest } from "../test/fake-requests.ts";
import { makeInvite } from "../test/invites.ts";
import { review } from "../test/people.ts";
import { HourCounts, LINE_MAX_BYTES } from "./person-record.ts";

const PHONE = deviceId(1);
const KEPT = deviceId(9);
const MULTIPLAYER = "2026-11-01";
const DAY_MS = 86_400_000;
const NAMES = ["dev-a", "dev-b", "dev-c", "dev-d"];

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: NAMES, multiplayerTerms: MULTIPLAYER, ...options });
  backends.push(backend);
  return backend;
}

/** The epoch entries of a fake head that lists the scope `peers` at each of `epochs`, beside the six scopes. */
function withPeers(...epochs: readonly (number | { readonly epoch: number; readonly from: number })[]): NonNullable<FakeHead["epochs"]> {
  return [
    ...FAKE_SCOPES.map((scope) => ({ scope, epoch: 1 })),
    ...epochs.map((each) => (typeof each === "number" ? { scope: "peers", epoch: each } : { scope: "peers", ...each })),
  ];
}

/** A person with an account, the heads stored for it and the line the backend holds, as the test last stored them. */
interface Owner {
  readonly backend: TestBackend;
  readonly who: SignedIn;
  device: string;
  readonly account: Uint8Array;
  readonly id: string;
  readonly heads: Uint8Array[];
  line: Uint8Array[];
}

/** The genesis `owner` stores for `name`: it lists a `biometric` key and the scope `peers` at epoch 1. */
function genesisOf(name: string, genesis: Partial<FakeHead> = {}): Uint8Array {
  return fakeHead({ seq: 0, devices: [PHONE], biometric: true, epochs: withPeers(1), salt: name, ...genesis });
}

/** The account `owner` starts for `name`, which a deployment's test pairs name before anyone signs in. */
const accountNamed = (name: string) => fakeHeadId(genesisOf(name));

/** Signs `name` in and stores its genesis. */
async function owner(backend: TestBackend, name: string, genesis: Partial<FakeHead> = {}, signedIn?: SignedIn): Promise<Owner> {
  const who = signedIn ?? (await devSignIn(backend, name));
  const head = genesisOf(name, genesis);
  const answer = await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(who.token)]));
  if (answer.status !== 200) {
    throw new Error(`the genesis answered ${answer.status} ${JSON.stringify(answer.json)}`);
  }
  const account = fakeHeadId(head);
  return { backend, who, device: PHONE, account, id: encodeBase64url(account), heads: [head], line: [] };
}

/** The next head on the stored chain: plain, listing what the genesis does, unless `more` says otherwise. */
function next(person: Owner, more: Partial<FakeHead> = {}): Uint8Array {
  const before = person.heads.at(-1) ?? new Uint8Array();
  return fakeHead({ seq: person.heads.length, devices: [person.device], epochs: withPeers(1), prev: encodeBase64url(fakeHeadId(before)), ...more });
}

/** A head that changes the trusted set, which a line states with a `set` statement. */
const setHead = (person: Owner, more: Partial<FakeHead> = {}) => next(person, { kind: "trusted", changesSet: true, ...more });
/** A head that carries a device change the phone's key signed: one that key's being trusted makes a change of the trusted set (`changesSet`), or not. */
const changeHead = (person: Owner, more: Partial<FakeHead>) => next(person, { changeBy: PHONE, changeAt: person.backend.clock.now, ...more });
/** A rotation head: it keeps one device, and the scope `peers` starts again at epoch 3. */
const rotationHead = (person: Owner, more: Partial<FakeHead> = {}) =>
  next(person, { kind: "rotation", devices: [KEPT], epochs: withPeers(3), floors: [{ scope: "peers", epoch: 3 }], ...more });

/** A first statement of the person's account, stating the chain's last head that moved the line, signed now. */
function first(person: Owner, more: Partial<FakeStatement> = {}): Uint8Array {
  const moved = person.heads.findLastIndex((head, seq) => seq === 0 || /"changesSet":true|"kind":"rotation"/.test(new TextDecoder().decode(head)));
  return fakeStatement({ account: person.id, n: 0, step: "first", seq: moved, at: person.backend.clock.now, ...more });
}

/** The statement after the line's tip that states the head about to be posted. */
function following(person: Owner, step: "set" | "rotate", more: Partial<FakeStatement> = {}): Uint8Array {
  const tip = person.line.at(-1) ?? new Uint8Array();
  return fakeStatement({
    account: person.id,
    n: person.line.length,
    step,
    seq: person.heads.length,
    at: person.backend.clock.now,
    prev: encodeBase64url(fakeStatementId(tip)),
    ...more,
  });
}

function card(person: Owner, epoch = 1, more: Partial<FakeCard> = {}): Uint8Array {
  return fakeCard({ account: person.id, epoch, ...more });
}

function write(person: Owner, method: string, target: string, body?: unknown, proof: { readonly role?: string } = {}): Promise<RawAnswer> {
  const request = body === undefined ? { method, target } : json(method, target, body);
  return person.backend.send(appWrite(person.backend, person.who.token, person.device, request, proof));
}

const putLineRaw = (person: Owner, statement: Uint8Array) => write(person, "PUT", "/v1/people/line", { statement: encodeBase64url(statement) });
const putCard = (person: Owner, bytes: Uint8Array) => write(person, "PUT", "/v1/people/card", { card: encodeBase64url(bytes) });

/** Puts a first statement and, when the backend stores it, keeps it as the person's line. */
async function putLine(person: Owner, statement: Uint8Array): Promise<RawAnswer> {
  const answer = await putLineRaw(person, statement);
  if (answer.status === 200) {
    person.line = [statement];
  }
  return answer;
}

/** Posts a head with what came with it and, when the backend stores it, keeps the head and its statement. */
async function post(person: Owner, head: Uint8Array, more: { readonly line?: Uint8Array; readonly card?: Uint8Array } = {}): Promise<RawAnswer> {
  const body = {
    head: encodeBase64url(head),
    ...(more.line === undefined ? {} : { line: encodeBase64url(more.line) }),
    ...(more.card === undefined ? {} : { card: encodeBase64url(more.card) }),
  };
  const answer = await person.backend.send(json("POST", "/v1/bundle", body, [bearer(person.who.token)]));
  if (answer.status === 200 && !person.heads.some((held) => Buffer.from(held).equals(head))) {
    person.heads.push(head);
    if (more.line !== undefined) {
      person.line.push(more.line);
    }
  }
  return answer;
}

function getPerson(asker: Owner, account: string, n?: number): Promise<RawAnswer> {
  const target = n === undefined ? `/v1/people/${account}` : `/v1/people/${account}?n=${n}`;
  return asker.backend.send({ method: "GET", target, headers: [bearer(asker.who.token)] });
}

const b64 = (bytes: Uint8Array) => encodeBase64url(bytes);
const answered = (answer: RawAnswer) => [answer.status, answer.json];
const refused = (code: string, detail?: string) => (detail === undefined ? { error: code } : { error: code, detail });

async function rows(backend: TestBackend, sql: string, values: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
  return (await backend.pool.query(sql, [...values])).rows;
}

const storedHeads = async (person: Owner) => (await rows(person.backend, "SELECT seq FROM api.bundle_heads WHERE user_id = $1", [person.who.user])).length;
const storedLine = (person: Owner) =>
  rows(person.backend, "SELECT n, statement FROM api.peer_lines WHERE user_id = $1 AND replaced IS NULL ORDER BY n", [person.who.user]);
const storedCards = (person: Owner) =>
  rows(person.backend, "SELECT epoch, card, identity, rotations, stored, replaced, by FROM api.peer_cards WHERE user_id = $1 ORDER BY seq", [person.who.user]);

describe("put_line (rule 209)", () => {
  it("begins the line with one first statement, answers its tip, and answers a retry the same, changing nothing", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const statement = first(ana);
    const expected = { n: 0, line: b64(fakeStatementId(statement)) };
    expect(answered(await putLine(ana, statement))).toEqual([200, expected]);
    expect(responseSchemas.put_line.safeParse(expected).success).toBe(true);
    backend.clock.now += 5000;
    expect(answered(await putLine(ana, statement))).toEqual([200, expected]);
    expect(await rows(backend, "SELECT gen, n, stored, replaced FROM api.peer_lines WHERE user_id = $1", [ana.who.user])).toEqual([
      { gen: 0, n: 0, stored: START, replaced: null },
    ]);
  });

  it("takes a request proof and needs the user's account", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const body = { statement: b64(first(ana)) };
    const bare = await backend.send(json("PUT", "/v1/people/line", body, [bearer(ana.who.token)]));
    expect(answered(bare)).toEqual([401, refused("proof_required")]);
    const nobody = await devSignIn(backend, "dev-b");
    const early = await backend.send(appWrite(backend, nobody.token, PHONE, json("PUT", "/v1/people/line", body)));
    expect(answered(early)).toEqual([409, refused("no_bundle")]);
    const cardless = await backend.send(appWrite(backend, nobody.token, PHONE, json("PUT", "/v1/people/card", { card: b64(card(ana)) })));
    expect(answered(cardless)).toEqual([409, refused("no_bundle")]);
    expect(answered(await backend.send(json("PUT", "/v1/people/card", { card: b64(card(ana)) }, [bearer(ana.who.token)])))).toEqual([
      401,
      refused("proof_required"),
    ]);
  });

  it("refuses a statement that isn't a first one as line_mismatch, with no line held and with one: it comes with its head or not at all", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const orphan = fakeStatement({ account: ana.id, n: 1, step: "set", seq: 1, at: backend.clock.now, prev: b64(new Uint8Array(32)) });
    expect(answered(await putLineRaw(ana, orphan))).toEqual([400, refused("line_refused", "line_mismatch")]);
    await putLine(ana, first(ana));
    expect(answered(await putLineRaw(ana, following(ana, "set")))).toEqual([400, refused("line_refused", "line_mismatch")]);
    expect(answered(await putLineRaw(ana, following(ana, "rotate")))).toEqual([400, refused("line_refused", "line_mismatch")]);
    expect(await storedLine(ana)).toHaveLength(1);
  });

  it("refuses, each with the core's code, bytes that are no statement, one a key outside the set signed, a bad signature, another account's, and one that says what the chain doesn't", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    const cases: [Uint8Array, string][] = [
      [new TextEncoder().encode("no statement"), "malformed"],
      [first(ana, { refuse: "unknown_key" }), "unknown_key"],
      [first(ana, { refuse: "bad_signature" }), "bad_signature"],
      [first(ben), "wrong_account"],
      [first(ana, { seq: 4 }), "line_mismatch"],
    ];
    for (const [statement, detail] of cases) {
      expect(answered(await putLineRaw(ana, statement)), detail).toEqual([400, refused("line_refused", detail)]);
    }
    expect(await storedLine(ana)).toEqual([]);
  });

  it("refuses a first statement signed more than two minutes ahead of the backend's own clock, and takes one at two minutes", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    expect(answered(await putLineRaw(ana, first(ana, { at: backend.clock.now + 120_001 })))).toEqual([400, refused("line_refused", "not_yet_valid")]);
    expect(await storedLine(ana)).toEqual([]);
    expect((await putLine(ana, first(ana, { at: backend.clock.now + 120_000 }))).status).toBe(200);
    // And with a line held: a start over timed far ahead would keep every honest later one from replacing it.
    expect(answered(await putLineRaw(ana, first(ana, { at: backend.clock.now + 120_002 })))).toEqual([400, refused("line_refused", "not_yet_valid")]);
  });

  it("starts the line over with a later first statement: the line it replaced is kept as replaced, and so is the newest card", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const old = first(ana);
    await putLine(ana, old);
    expect((await post(ana, setHead(ana), { line: following(ana, "set") })).status).toBe(200);
    const held = card(ana);
    expect((await putCard(ana, held)).status).toBe(200);
    backend.clock.now += 60_000;
    const again = first(ana);
    expect(answered(await putLine(ana, again))).toEqual([200, { n: 0, line: b64(fakeStatementId(again)) }]);
    expect(await rows(backend, "SELECT gen, n, replaced FROM api.peer_lines WHERE user_id = $1 ORDER BY gen, n", [ana.who.user])).toEqual([
      { gen: 0, n: 0, replaced: START + 60_000 },
      { gen: 0, n: 1, replaced: START + 60_000 },
      { gen: 1, n: 0, replaced: null },
    ]);
    expect(await storedCards(ana)).toMatchObject([{ epoch: 1, replaced: START + 60_000, by: "line" }]);
    // The record now: the new statement 0, whatever `n` the asker pinned, and no card until one is published again.
    expect((await getPerson(ana, ana.id, 1)).json).toEqual({ account: ana.id, first: b64(again), line: [] });
    // The same epoch's card is published again, and stored as the newest: the history keeps both.
    backend.clock.now += 1000;
    expect(answered(await putCard(ana, held))).toEqual([200, { epoch: 1, at: START + 61_000 }]);
    expect(await storedCards(ana)).toMatchObject([
      { epoch: 1, replaced: START + 60_000, by: "line" },
      { epoch: 1, replaced: null, by: null },
    ]);
  });

  it("puts no replaced line back: an older statement 0 sent again, and one signed at the same time, are stale_line", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const old = first(ana);
    await putLine(ana, old);
    backend.clock.now += 1000;
    const newer = first(ana);
    await putLine(ana, newer);
    expect(answered(await putLineRaw(ana, old))).toEqual([400, refused("line_refused", "stale_line")]);
    expect(answered(await putLineRaw(ana, first(ana, { at: backend.clock.now - 1000, salt: "same time" })))).toEqual([
      400,
      refused("line_refused", "stale_line"),
    ]);
    expect(answered(await putLineRaw(ana, first(ana, { at: backend.clock.now, salt: "equal" })))).toEqual([400, refused("line_refused", "stale_line")]);
    expect((await getPerson(ana, ana.id)).json).toMatchObject({ first: b64(newer) });
  });

  it("stores 20 first statements a UTC day and refuses the 21st, a retry of the held one too, until the day turns", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    for (let made = 0; made < PERSON_LIMITS.firstStatementsPerDay; made += 1) {
      backend.clock.now += 1;
      expect((await putLine(ana, first(ana))).status, String(made)).toBe(200);
    }
    backend.clock.now += 1;
    expect(answered(await putLineRaw(ana, first(ana)))).toEqual([429, refused("rate_limited")]);
    expect(answered(await putLineRaw(ana, ana.line[0] ?? new Uint8Array()))).toEqual([429, refused("rate_limited")]);
    backend.clock.now = START - (START % DAY_MS) + DAY_MS;
    const who = await devSignIn(backend, "dev-a");
    expect((await putLine({ ...ana, who }, first(ana))).status).toBe(200);
  });
});

describe("put_card (rule 203)", () => {
  it("refuses a card before the account has a line as no_line, then stores one and answers its epoch and when", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    expect(answered(await putCard(ana, card(ana)))).toEqual([400, refused("card_refused", "no_line")]);
    await putLine(ana, first(ana));
    backend.clock.now += 2000;
    const bytes = card(ana);
    const expected = { epoch: 1, at: START + 2000 };
    expect(answered(await putCard(ana, bytes))).toEqual([200, expected]);
    expect(responseSchemas.put_card.safeParse(expected).success).toBe(true);
    expect(await storedCards(ana)).toEqual([
      { epoch: 1, card: Buffer.from(bytes), identity: Buffer.from(fakeIdentity(0)), rotations: 0, stored: START + 2000, replaced: null, by: null },
    ]);
  });

  it("answers a card for the epoch it holds with the card held, changing nothing: a retry, and a second device's card", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    const bytes = card(ana);
    await putCard(ana, bytes);
    backend.clock.now += 9000;
    expect(answered(await putCard(ana, bytes))).toEqual([200, { epoch: 1, at: START }]);
    expect(answered(await putCard(ana, card(ana, 1, { salt: "a second device" })))).toEqual([200, { epoch: 1, at: START }]);
    expect(await storedCards(ana)).toMatchObject([{ card: Buffer.from(bytes), stored: START }]);
  });

  it("refuses, each with the core's code, another account's card, one the identity didn't sign, and one for an epoch the head doesn't list", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    await putLine(ana, first(ana));
    const cases: [Uint8Array, string][] = [
      [new TextEncoder().encode("no card"), "malformed"],
      [card(ben), "wrong_account"],
      [card(ana, 1, { refuse: "bad_signature" }), "bad_signature"],
      [card(ana, 1, { refuse: "invalid_key" }), "invalid_key"],
      [card(ana, 7), "key_mismatch"],
    ];
    for (const [bytes, detail] of cases) {
      expect(answered(await putCard(ana, bytes)), detail).toEqual([400, refused("card_refused", detail)]);
    }
    expect(await storedCards(ana)).toEqual([]);
  });

  it("takes only the highest writable epoch: an older one is not_writable, and so is one that hasn't started, until it has", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    await putCard(ana, card(ana, 1));
    // Epoch 2 starts in ten minutes: epoch 1 stays the highest writable one until two minutes before.
    const starts = backend.clock.now + 600_000;
    expect((await post(ana, next(ana, { epochs: withPeers(1, { epoch: 2, from: starts }) }))).status).toBe(200);
    expect(answered(await putCard(ana, card(ana, 2)))).toEqual([400, refused("card_refused", "not_writable")]);
    expect(await storedCards(ana)).toHaveLength(1);
    backend.clock.now = starts - 120_000;
    const who = await devSignIn(backend, "dev-a");
    const later = { ...ana, who };
    expect(answered(await putCard(later, card(ana, 2)))).toEqual([200, { epoch: 2, at: starts - 120_000 }]);
    // The card of the higher epoch replaced the one before, which is kept with when and by what.
    expect(await storedCards(ana)).toMatchObject([
      { epoch: 1, replaced: starts - 120_000, by: "card" },
      { epoch: 2, replaced: null, by: null },
    ]);
    // Epoch 1 is still writable for the two minutes around the turn, but no longer the highest.
    expect(answered(await putCard(later, card(ana, 1)))).toEqual([400, refused("card_refused", "not_writable")]);
  });

  it("refuses a card behind the one held as stale_card", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a", { epochs: withPeers(1, 2) });
    await putLine(ana, first(ana));
    expect((await putCard(ana, card(ana, 2))).status).toBe(200);
    // A head that lists epoch 1 alone again: its card verifies and its epoch is the highest writable, and the card held is ahead of it.
    expect((await post(ana, next(ana, { epochs: withPeers(1) }))).status).toBe(200);
    expect(answered(await putCard(ana, card(ana, 1)))).toEqual([400, refused("card_refused", "stale_card")]);
    expect(await storedCards(ana)).toMatchObject([{ epoch: 2, replaced: null }]);
  });

  it("refuses a card the replaced identity signed as old_identity, for good, and one of an epoch below the rotation epoch", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    await putCard(ana, card(ana, 1));
    expect((await post(ana, rotationHead(ana, { epochs: withPeers(1, 3) }), { line: following(ana, "rotate") })).status).toBe(200);
    ana.device = KEPT;
    expect(answered(await putCard(ana, card(ana, 3)))).toEqual([400, refused("card_refused", "old_identity")]);
    expect(answered(await putCard(ana, card(ana, 1, { rotations: 1 })))).toEqual([400, refused("card_refused", "rotated_epoch")]);
    expect(answered(await putCard(ana, card(ana, 3, { rotations: 1 })))).toEqual([200, { epoch: 3, at: START }]);
    expect(await storedCards(ana)).toMatchObject([
      { epoch: 1, rotations: 0, identity: Buffer.from(fakeIdentity(0)), by: "rotation" },
      { epoch: 3, rotations: 1, identity: Buffer.from(fakeIdentity(1)), by: null },
    ]);
  });

  it("refuses a card that would give its epoch a fifth signing key as too_many_keys, never one of a key it holds, and forgets a key after 90 days", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const restart = async () => {
      backend.clock.now += 1;
      expect((await putLine(ana, first(ana))).status).toBe(200);
    };
    for (const salt of ["k0", "k1", "k2", "k3"]) {
      await restart();
      expect((await putCard(ana, card(ana, 1, { salt }))).status, salt).toBe(200);
    }
    await restart();
    expect(answered(await putCard(ana, card(ana, 1, { salt: "k4" })))).toEqual([400, refused("card_refused", "too_many_keys")]);
    // A key the epoch holds is taken however often it comes: the oldest, then 15 times more, up to the day's 20 cards.
    expect((await putCard(ana, card(ana, 1, { salt: "k0" }))).status).toBe(200);
    for (let again = 0; again < 15; again += 1) {
      await restart();
      expect((await putCard(ana, card(ana, 1, { salt: "k0" }))).status, String(again)).toBe(200);
    }
    const keys = await rows(backend, "SELECT DISTINCT spk FROM api.peer_cards WHERE user_id = $1 AND epoch = 1", [ana.who.user]);
    expect(await storedCards(ana)).toHaveLength(20);
    expect(keys.map((row) => Buffer.from(row.spk as Uint8Array).toString("hex")).sort()).toEqual(
      ["k0", "k1", "k2", "k3"].map((salt) => Buffer.from(fakeCardKey(salt)).toString("hex")).sort(),
    );
    // 90 days after k1 to k3 were replaced, only k0's newest card counts, and a new key is taken.
    backend.clock.now += PERSON_LIMITS.keptMs + DAY_MS;
    const later = { ...ana, who: await devSignIn(backend, "dev-a") };
    expect((await putLine(later, first(later))).status).toBe(200);
    expect((await putCard(later, card(ana, 1, { salt: "k4" }))).status).toBe(200);
  });

  it("stores 20 cards a UTC day and refuses the 21st before anything else", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    for (let made = 0; made < PERSON_LIMITS.cardsPerDay; made += 1) {
      backend.clock.now += 1;
      expect((await putLine(ana, first(ana))).status).toBe(200);
      // Four keys, each published five times: no fifth key, which step 7 would refuse.
      expect((await putCard(ana, card(ana, 1, { salt: String(made % PERSON_LIMITS.keysPerEpoch) }))).status, String(made)).toBe(200);
    }
    expect(await storedCards(ana)).toHaveLength(20);
    expect(answered(await putCard(ana, card(ana)))).toEqual([429, refused("rate_limited")]);
    expect(answered(await putCard(ana, new TextEncoder().encode("no card")))).toEqual([429, refused("rate_limited")]);
    backend.clock.now = START - (START % DAY_MS) + DAY_MS;
    const who = await devSignIn(backend, "dev-a");
    expect((await putCard({ ...ana, who }, card(ana))).status).toBe(200);
  });
});

describe("post_bundle_head with line and card (rule 22)", () => {
  it("refuses a head that changes the trusted set, on an account that has a line, without its statement: line_missing, and nothing is stored", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    const head = setHead(ana);
    expect(answered(await post(ana, head))).toEqual([400, refused("bundle_refused", "line_missing")]);
    expect(await storedHeads(ana)).toBe(1);
    expect(await storedLine(ana)).toHaveLength(1);
    // The same head with its statement is taken: the refusal left the chain as it was.
    const statement = following(ana, "set");
    expect((await post(ana, head, { line: statement })).status).toBe(200);
    expect(await storedHeads(ana)).toBe(2);
    expect(await storedLine(ana)).toEqual([
      { n: 0, statement: Buffer.from(ana.line[0] ?? new Uint8Array()) },
      { n: 1, statement: Buffer.from(statement) },
    ]);
    expect((await getPerson(ana, ana.id)).json).toEqual({ account: ana.id, first: b64(ana.line[0] ?? new Uint8Array()), line: [b64(statement)] });
  });

  it("refuses a rotation head with no handoff the same way, and takes it with one", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    const head = rotationHead(ana);
    expect(answered(await post(ana, head))).toEqual([400, refused("bundle_refused", "line_missing")]);
    expect(await storedHeads(ana)).toBe(1);
    expect(await rows(backend, "SELECT chain_rotated FROM api.users WHERE id = $1", [ana.who.user])).toEqual([{ chain_rotated: null }]);
    expect((await post(ana, head, { line: following(ana, "rotate") })).status).toBe(200);
    expect(await storedLine(ana)).toHaveLength(2);
  });

  it("stores neither the head nor a statement the line check refuses, with the code that refused it", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    await putLine(ana, first(ana));
    const head = setHead(ana);
    const cases: [Uint8Array, string][] = [
      [new TextEncoder().encode("no statement"), "malformed"],
      [following(ana, "set", { refuse: "unknown_key" }), "unknown_key"],
      [following(ana, "set", { refuse: "bad_signature" }), "bad_signature"],
      [following(ana, "set", { prev: b64(new Uint8Array(32)) }), "line_broken"],
      [following(ana, "set", { n: 2 }), "line_broken"],
      [following(ana, "set", { seq: 0 }), "line_mismatch"],
      [following(ana, "rotate"), "line_mismatch"],
      [following(ana, "set", { account: ben.id }), "wrong_account"],
    ];
    for (const [statement, detail] of cases) {
      expect(answered(await post(ana, head, { line: statement })), detail).toEqual([400, refused("bundle_refused", detail)]);
    }
    expect(await storedHeads(ana)).toBe(1);
    expect(await storedLine(ana)).toHaveLength(1);
    expect((await post(ana, head, { line: following(ana, "set") })).status).toBe(200);
  });

  it("takes no first statement with a head: no head begins a line or starts one over", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    // No line held: the head would begin one.
    const head = setHead(ana);
    expect(answered(await post(ana, head, { line: first(ana, { seq: 1 }) }))).toEqual([400, refused("bundle_refused", "line_mismatch")]);
    expect(await storedHeads(ana)).toBe(1);
    // A line held: the head would start it over.
    await putLine(ana, first(ana));
    backend.clock.now += 1000;
    expect(answered(await post(ana, head, { line: first(ana, { seq: 1 }) }))).toEqual([400, refused("bundle_refused", "line_mismatch")]);
    expect(await storedHeads(ana)).toBe(1);
    expect(await storedLine(ana)).toEqual([{ n: 0, statement: Buffer.from(ana.line[0] ?? new Uint8Array()) }]);
  });

  it("refuses a line sent with a head that changes neither, and with a genesis, as invalid_request", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    expect(answered(await post(ana, next(ana), { line: following(ana, "set") }))).toEqual([400, refused("invalid_request")]);
    expect(await storedHeads(ana)).toBe(1);
    expect(await storedLine(ana)).toHaveLength(1);
    const who = await devSignIn(backend, "dev-b");
    const genesis = fakeHead({ seq: 0, devices: [PHONE], biometric: true, epochs: withPeers(1), salt: "dev-b" });
    const account = b64(fakeHeadId(genesis));
    const statement = fakeStatement({ account, n: 0, step: "first", seq: 0, at: backend.clock.now });
    const body = { head: b64(genesis), line: b64(statement) };
    expect(answered(await backend.send(json("POST", "/v1/bundle", body, [bearer(who.token)])))).toEqual([400, refused("invalid_request")]);
    expect(await rows(backend, "SELECT account FROM api.users WHERE id = $1", [who.user])).toEqual([{ account: null }]);
    // A card with a genesis never refuses it: the account it starts has no line yet.
    const carded = await backend.send(json("POST", "/v1/bundle", { head: b64(genesis), card: b64(fakeCard({ account, epoch: 1 })) }, [bearer(who.token)]));
    expect(carded.json).toMatchObject({ seq: 0, card: "no_line" });
  });

  it("takes a head that changes the trusted set, and a rotation, with no statement on an account that has no line", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    expect((await post(ana, setHead(ana))).status).toBe(200);
    expect((await post(ana, rotationHead(ana))).status).toBe(200);
    expect(await storedHeads(ana)).toBe(3);
    // A statement that isn't a first one has no line to follow there.
    const orphan = fakeStatement({ account: ana.id, n: 1, step: "set", seq: 3, at: backend.clock.now, prev: b64(new Uint8Array(32)) });
    ana.device = KEPT;
    const head = next(ana, { kind: "trusted", changesSet: true, devices: [KEPT], epochs: withPeers(3) });
    expect(answered(await post(ana, head, { line: orphan }))).toEqual([400, refused("bundle_refused", "line_broken")]);
    // The account states itself as it stands in its first statement, when it publishes one.
    expect((await putLine(ana, first(ana))).status).toBe(200);
  });

  it("stores a rotation head, its handoff and the new card in one step, and marks the card before replaced by the rotation", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    const old = card(ana, 1);
    await putCard(ana, old);
    backend.clock.now += 3000;
    const handoff = following(ana, "rotate");
    const fresh = card(ana, 3, { rotations: 1 });
    const answer = await post(ana, rotationHead(ana), { line: handoff, card: fresh });
    expect(answer.json).toEqual({ seq: 1, id: b64(fakeHeadId(ana.heads[1] ?? new Uint8Array())), card: "stored" });
    expect(responseSchemas.post_bundle_head.safeParse(answer.json).success).toBe(true);
    expect(await storedCards(ana)).toMatchObject([
      { epoch: 1, card: Buffer.from(old), replaced: START + 3000, by: "rotation" },
      { epoch: 3, card: Buffer.from(fresh), identity: Buffer.from(fakeIdentity(1)), rotations: 1, stored: START + 3000, replaced: null },
    ]);
    expect((await getPerson(ana, ana.id)).json).toEqual({
      account: ana.id,
      first: b64(ana.line[0] ?? new Uint8Array()),
      line: [b64(handoff)],
      card: b64(fresh),
      at: START + 3000,
    });
  });

  it("serves the line and no card from a rotation until the new card is stored, and never the replaced identity's card", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    await putCard(ana, card(ana, 1));
    const handoff = following(ana, "rotate");
    // The card that came with the head is the replaced identity's: the head is stored all the same, and the answer says why the card wasn't.
    const answer = await post(ana, rotationHead(ana), { line: handoff, card: card(ana, 3) });
    expect(answer.json).toMatchObject({ seq: 1, card: "old_identity" });
    expect((await getPerson(ana, ana.id)).json).toEqual({ account: ana.id, first: b64(ana.line[0] ?? new Uint8Array()), line: [b64(handoff)] });
    expect(await storedCards(ana)).toMatchObject([{ epoch: 1, by: "rotation" }]);
  });

  it("never refuses a head for its card, and answers a head held already with the card's answer again", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    await putLine(ana, first(ana));
    const head = next(ana, { epochs: withPeers(1, 2) });
    expect((await post(ana, head, { card: card(ben, 2) })).json).toMatchObject({ seq: 1, card: "wrong_account" });
    expect(await storedHeads(ana)).toBe(2);
    expect((await post(ana, head, { card: card(ana, 2) })).json).toMatchObject({ seq: 1, card: "stored" });
    backend.clock.now += 1000;
    expect((await post(ana, head, { card: card(ana, 2) })).json).toMatchObject({ seq: 1, card: "stored" });
    expect((await post(ana, head, { card: card(ana, 1) })).json).toMatchObject({ seq: 1, card: "not_writable" });
    expect(await storedCards(ana)).toMatchObject([{ epoch: 2, stored: START, replaced: null }]);
    expect(await storedHeads(ana)).toBe(2);
  });
});

/** Two people who each accepted the multiplayer terms, the second having used an invite of the first. */
/**
 * Two accounts linked by a redemption (rule 188), which from 1.76 makes a contact row for each (rule 232): each with the terms and a line,
 * which the invite routes need. `byEmail` signs them in by email, as a deployment that takes no dev sign-in needs, and then answers the
 * redemption's refusal too: such a deployment that names no multiplayer terms version refuses it.
 */
async function invitedPair(backend: TestBackend, byEmail = false): Promise<{ readonly ana: Owner; readonly ben: Owner; readonly redeemed: RawAnswer }> {
  // Production takes no dev sign-in: its people sign in by email.
  const ana = await owner(backend, "dev-a", {}, byEmail ? await emailSignIn(backend, "ana@example.com") : undefined);
  const ben = await owner(backend, "dev-b", {}, byEmail ? await emailSignIn(backend, "ben@example.com") : undefined);
  for (const each of [ana, ben]) {
    await write(each, "PUT", "/v1/terms", { version: MULTIPLAYER });
    expect((await putLine(each, first(each))).status).toBe(200);
  }
  const made = makeInvite(ana.account);
  await write(ana, "POST", "/v1/invites", made.body);
  const redeemed = await write(ben, "POST", `/v1/invites/${made.path}/redemption`, made.redemption);
  if (!byEmail) {
    expect(redeemed.status).toBe(200);
  }
  return { ana, ben, redeemed };
}

/** An account's record while it has a line and no card: its statement 0, and the line after it, which is empty. */
const lineOnly = (person: Owner) => ({ account: person.id, first: b64(person.line[0] ?? new Uint8Array()), line: [] });

/** Stores statements straight into the account's line, as heads with their statements would over years. */
async function lengthen(person: Owner, upTo: number, pad = 0): Promise<void> {
  for (let n = person.line.length; n <= upTo; n += 1) {
    const statement = following(person, "set", { seq: n, pad });
    await person.backend.pool.query("INSERT INTO api.peer_lines (user_id, gen, n, id, statement, stored) VALUES ($1, 0, $2, $3, $4, $5)", [
      person.who.user,
      n,
      fakeStatementId(statement),
      statement,
      person.backend.clock.now,
    ]);
    person.line.push(statement);
  }
}

const UNKNOWN = [404, { error: "person_unknown" }];

describe("get_person (rule 204)", () => {
  it("answers the account alone while it has no line, then its statement 0, the line from the asker's number, the card and when", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    expect(answered(await getPerson(ana, ana.id))).toEqual([200, { account: ana.id }]);
    await putLine(ana, first(ana));
    await lengthen(ana, 3);
    const bytes = card(ana);
    await putCard(ana, bytes);
    const line = ana.line.map(b64);
    const whole = { account: ana.id, first: line[0], card: b64(bytes), at: START };
    expect((await getPerson(ana, ana.id)).json).toEqual({ ...whole, line: line.slice(1) });
    // With `n` 0 the line begins with statement 0 again; `first` is served whatever `n` says; past the tip the line is empty.
    expect((await getPerson(ana, ana.id, 0)).json).toEqual({ ...whole, line });
    expect((await getPerson(ana, ana.id, 3)).json).toEqual({ ...whole, line: line.slice(3) });
    expect((await getPerson(ana, ana.id, 4)).json).toEqual({ ...whole, line: [] });
    const far = await getPerson(ana, ana.id, 4_294_967_295);
    expect(far.json).toEqual({ ...whole, line: [] });
    expect(responseSchemas.get_person.safeParse(far.json).success).toBe(true);
    expect((await getPerson(ana, ana.id, 4_294_967_296)).status).toBe(400);
  });

  it("answers at most 256 statements, with `more` exactly when others follow", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    await lengthen(ana, 256);
    const line = ana.line.map(b64);
    // Statements 1 to 256 are 256: all of them, and nothing follows.
    expect((await getPerson(ana, ana.id)).json).toEqual({ account: ana.id, first: line[0], line: line.slice(1) });
    // From 0 they are 257: the first 256, and `more`.
    expect((await getPerson(ana, ana.id, 0)).json).toEqual({ account: ana.id, first: line[0], line: line.slice(0, 256), more: true });
    await lengthen(ana, 257);
    const paged = await getPerson(ana, ana.id);
    expect(paged.json).toEqual({ account: ana.id, first: line[0], line: ana.line.map(b64).slice(1, 257), more: true });
    expect(responseSchemas.get_person.safeParse(paged.json).success).toBe(true);
    expect((await getPerson(ana, ana.id, 257)).json).toEqual({ account: ana.id, first: line[0], line: [b64(ana.line[257] ?? new Uint8Array())] });
  });

  it("serves each account of a redemption the other's record, by their rows, and an unrelated account and an unknown one the same refusal", async () => {
    const backend = await started();
    const { ana, ben } = await invitedPair(backend);
    await putLine(ana, first(ana));
    await putCard(ana, card(ana));
    const record = { account: ana.id, first: b64(ana.line[0] ?? new Uint8Array()), line: [], card: b64(card(ana)), at: START };
    expect(answered(await getPerson(ben, ana.id))).toEqual([200, record]);
    expect(answered(await getPerson(ana, ben.id))).toEqual([200, lineOnly(ben)]);
    const cat = await owner(backend, "dev-c");
    const nobody = b64(new Uint8Array(32).fill(0xee));
    const unrelated = await getPerson(cat, ana.id);
    const unknown = await getPerson(cat, nobody);
    expect(answered(unrelated)).toEqual(UNKNOWN);
    expect(answered(unknown)).toEqual(UNKNOWN);
    expect(answered(await getPerson(ana, cat.id))).toEqual(UNKNOWN);
    // An invite made and not used relates nobody.
    const open = makeInvite(ana.account);
    await write(ana, "PUT", "/v1/terms", { version: MULTIPLAYER });
    expect((await write(ana, "POST", "/v1/invites", open.body)).status).toBe(200);
    expect(answered(await getPerson(cat, ana.id))).toEqual(UNKNOWN);
  });

  it("serves the two accounts of a test pair each other's record, and the edge's service request as the account it names", async () => {
    const backend = await started({ peopleTestPairs: [[accountNamed("dev-a"), accountNamed("dev-b")]] });
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    const cat = await owner(backend, "dev-c");
    await putLine(ana, first(ana));
    const record = { account: ana.id, first: b64(ana.line[0] ?? new Uint8Array()), line: [] };
    expect(answered(await getPerson(ben, ana.id))).toEqual([200, record]);
    expect(answered(await getPerson(cat, ana.id))).toEqual(UNKNOWN);
    const edge = (asking: Owner, target: string, more: Record<string, unknown> = {}) =>
      backend.send(serviceRequest(backend, { method: "GET", target, account: asking.account, ...more }));
    expect(answered(await edge(ben, `/v1/people/${ana.id}?n=0`))).toEqual([200, { ...record, line: [record.first] }]);
    expect(answered(await edge(cat, `/v1/people/${ana.id}`))).toEqual(UNKNOWN);
    // It takes no intent, and the key-release Worker and the review page never call it.
    expect((await edge(ben, `/v1/people/${ana.id}`, { intent: new Uint8Array(32).fill(3) })).json).toEqual(refused("invalid_request"));
    expect((await edge(ben, `/v1/people/${ana.id}`, { key: "keyrelease-1" })).json).toEqual(refused("caller_not_allowed"));
    expect((await review(backend, "GET", `/v1/people/${ana.id}`)).json).toEqual(refused("caller_not_allowed"));
  });

  it("answers a related account that was deleted as person_gone, and to an unrelated one as unknown", async () => {
    // A test pair relates the two whatever is stored: the purge deletes every contact row naming the account it purges (rule 121).
    const backend = await started({ deletionWaitMs: 60_000, peopleTestPairs: [[accountNamed("dev-a"), accountNamed("dev-b")]] });
    const { ana, ben } = await invitedPair(backend);
    const cat = await owner(backend, "dev-c");
    expect((await write(ben, "POST", "/v1/deletion", undefined, { role: "biometric" })).status).toBe(200);
    backend.clock.now += 60_000;
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    expect(await rows(backend, "SELECT 1 FROM api.contacts")).toHaveLength(0);
    expect(answered(await getPerson(ana, ben.id))).toEqual([410, refused("person_gone")]);
    expect(answered(await getPerson(cat, ben.id))).toEqual(UNKNOWN);
  });

  it("answers an account linked only by rows the purge deleted as unknown: the relation went with the rows", async () => {
    const backend = await started({ deletionWaitMs: 60_000 });
    const { ana, ben } = await invitedPair(backend);
    expect((await write(ben, "POST", "/v1/deletion", undefined, { role: "biometric" })).status).toBe(200);
    backend.clock.now += 60_000;
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    expect(answered(await getPerson(ana, ben.id))).toEqual(UNKNOWN);
  });

  it.each(["production", "standalone"] as const)(
    "on %s naming no multiplayer terms version answers an account its own record alone: no redemption is taken, so no row opens another's",
    async (deployment) => {
      // No code reads the deployment's name here (rule 204, from 1.76): naming no multiplayer terms version keeps production closed, since
      // every redemption is then refused (rule 188, step 2). A real config refuses test pairs there (config.test.ts).
      const backend = await startBackend({ devNames: NAMES, deployment });
      backends.push(backend);
      const { ana, ben, redeemed } = await invitedPair(backend, true);
      expect(answered(redeemed)).toEqual([403, refused("terms_required")]);
      expect(await rows(backend, "SELECT 1 FROM api.contacts")).toHaveLength(0);
      await putLine(ana, first(ana));
      expect(answered(await getPerson(ana, ana.id))).toEqual([200, lineOnly(ana)]);
      expect(answered(await getPerson(ben, ana.id))).toEqual(UNKNOWN);
      expect(answered(await getPerson(ana, ben.id))).toEqual(UNKNOWN);
      expect(answered(await backend.send(serviceRequest(backend, { method: "GET", target: `/v1/people/${ana.id}`, account: ben.account })))).toEqual(UNKNOWN);
      // `put_line` and `put_card` are open there: an account that has its line and card before people ship needs no migration then.
      expect((await putCard(ana, card(ana))).status).toBe(200);
    },
  );

  it("answers a blocked and a restricted account as before: neither is read", async () => {
    const backend = await started();
    const { ana, ben } = await invitedPair(backend);
    await putLine(ana, first(ana));
    const before = (await getPerson(ben, ana.id)).json;
    // Ana's block deletes her own row (rule 178); Ben's row still relates the two either way, and the block itself is never read.
    expect((await write(ana, "PUT", `/v1/blocks/${ben.id}`)).status).toBe(200);
    for (const each of [ana, ben]) {
      await backend.pool.query("INSERT INTO api.restrictions (user_id, reason, at) VALUES ($1, 'spam', $2)", [each.who.user, backend.clock.now]);
    }
    expect(answered(await getPerson(ben, ana.id))).toEqual([200, before]);
    expect(answered(await getPerson(ana, ben.id))).toEqual([200, lineOnly(ben)]);
  });

  it("refuses the 601st request of an hour from one asking account, a refused one counted too, and names no asked account in its log line", async () => {
    const backend = await started({ personReadsPerHour: 3 });
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    expect((await getPerson(ana, ana.id)).status).toBe(200);
    expect((await getPerson(ana, ben.id)).status).toBe(404);
    expect((await getPerson(ana, ana.id)).status).toBe(200);
    const limitedRead = await getPerson(ana, ana.id);
    expect(answered(limitedRead)).toEqual([429, refused("rate_limited")]);
    expect(limitedRead.headers["retry-after"]).toBe("3600");
    expect((await getPerson(ben, ben.id)).status).toBe(200);
    backend.clock.now += 3_600_000;
    const who = await devSignIn(backend, "dev-a");
    expect((await getPerson({ ...ana, who }, ana.id)).status).toBe(200);
    const lines = backend.logged.filter((line) => line.event === "request" && line.fields.route === "get_person");
    expect(lines.length).toBeGreaterThan(4);
    expect(JSON.stringify(lines)).not.toContain(ana.id);
    expect(JSON.stringify(lines)).not.toContain(ben.id);
  });
});

describe("get_people_self (rule 207)", () => {
  const self = (backend: TestBackend, who: Owner, more: Record<string, unknown> = {}) =>
    backend.send(serviceRequest(backend, { method: "GET", target: "/v1/people/self", account: who.account, ...more }));

  it("answers a Sylo its own blocks in order, its standing, its card and its test pairs, and nothing of anyone else", async () => {
    const [a, b, c] = [accountNamed("dev-a"), accountNamed("dev-b"), accountNamed("dev-c")];
    const backend = await started({
      peopleTestPairs: [
        [a, b],
        [c, a],
      ],
    });
    const ana = await owner(backend, "dev-a");
    const ben = await owner(backend, "dev-b");
    const dee = await owner(backend, "dev-d");
    expect(answered(await self(backend, dee))).toEqual([200, { blocks: [], restricted: false, terms_ok: false, contacts: [] }]);
    const blocked = [new Uint8Array(32).fill(9), new Uint8Array(32).fill(2), new Uint8Array(32).fill(5)];
    for (const account of blocked) {
      expect((await write(ana, "PUT", `/v1/blocks/${b64(account)}`)).status).toBe(200);
    }
    await write(ana, "PUT", "/v1/terms", { version: MULTIPLAYER });
    await putLine(ana, first(ana));
    await putCard(ana, card(ana));
    await backend.pool.query("INSERT INTO api.restrictions (user_id, reason, at) VALUES ($1, 'spam', $2)", [ana.who.user, backend.clock.now]);
    const answer = await self(backend, ana);
    expect(answered(answer)).toEqual([
      200,
      {
        blocks: [2, 5, 9].map((fill) => b64(new Uint8Array(32).fill(fill))),
        restricted: true,
        terms_ok: true,
        card: b64(card(ana)),
        test_peers: [b, c].sort((x, y) => Buffer.compare(x, y)).map(b64),
        contacts: [],
        first: b64(fakeStatementId(first(ana))),
        tip: { n: 0, id: b64(fakeStatementId(first(ana))) },
      },
    ]);
    expect(responseSchemas.get_people_self.safeParse(answer.json).success).toBe(true);
    expect((await self(backend, ben)).json).toEqual({ blocks: [], restricted: false, terms_ok: false, test_peers: [b64(a)], contacts: [] });
  });

  it("says terms_ok false for a record below the multiplayer version, and where the deployment names none", async () => {
    const backend = await started({ multiplayerTerms: "2026-12-01" });
    const ana = await owner(backend, "dev-a");
    await write(ana, "PUT", "/v1/terms", { version: MULTIPLAYER });
    expect((await self(backend, ana)).json).toMatchObject({ terms_ok: false });
    const unnamed = await startBackend({ devNames: NAMES });
    backends.push(unnamed);
    const ben = await owner(unnamed, "dev-b");
    await write(ben, "PUT", "/v1/terms", { version: "2026-01-01" });
    expect((await self(unnamed, ben)).json).toMatchObject({ terms_ok: false });
  });

  it("is the edge's alone, with no intent: no app, key-release or review caller calls it", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const app = await backend.send({ method: "GET", target: "/v1/people/self", headers: [bearer(ana.who.token)] });
    expect(answered(app)).toEqual([403, refused("caller_not_allowed")]);
    expect(answered(await self(backend, ana, { key: "keyrelease-1" }))).toEqual([403, refused("caller_not_allowed")]);
    expect(answered(await review(backend, "GET", "/v1/people/self"))).toEqual([403, refused("caller_not_allowed")]);
    expect(answered(await self(backend, ana, { intent: new Uint8Array(32).fill(3) }))).toEqual([400, refused("invalid_request")]);
  });
});

describe("the card history (rule 205)", () => {
  const history = (backend: TestBackend, account: string, query = "") => review(backend, "GET", `/v1/ops/people/${account}/cards${query}`);
  /** A page of two below an epoch. */
  const below = (epoch: number) => `?limit=2&before=${epoch}`;
  const cardsOf = (answer: RawAnswer): unknown[] => (Array.isArray(answer.json?.cards) ? answer.json.cards : []);

  /** A person whose `peers` epoch turned three times, then rotated: four cards, the first three replaced. */
  async function turned(backend: TestBackend): Promise<{ readonly ana: Owner; readonly cards: Uint8Array[] }> {
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    const cards: Uint8Array[] = [];
    for (const epoch of [1, 2, 3]) {
      if (epoch > 1) {
        backend.clock.now += 1000;
        expect((await post(ana, next(ana, { epochs: withPeers(epoch) }))).status).toBe(200);
      }
      cards.push(card(ana, epoch));
      expect((await putCard(ana, cards.at(-1) ?? new Uint8Array())).status).toBe(200);
    }
    backend.clock.now += 1000;
    cards.push(fakeCard({ account: ana.id, epoch: 5, rotations: 1 }));
    const rotation = rotationHead(ana, { epochs: withPeers(5), floors: [{ scope: "peers", epoch: 5 }] });
    expect((await post(ana, rotation, { line: following(ana, "rotate"), card: cards.at(-1) ?? new Uint8Array() })).json).toMatchObject({ card: "stored" });
    return { ana, cards };
  }

  it("serves the review page every card, highest epoch first, each with the identity it verified under and what replaced it", async () => {
    const backend = await started();
    const { ana, cards } = await turned(backend);
    const old = b64(fakeIdentity(0));
    const answer = await history(backend, ana.id);
    expect(answered(answer)).toEqual([
      200,
      {
        cards: [
          { card: b64(cards[3] ?? new Uint8Array()), identity: b64(fakeIdentity(1)), rotations: 1, stored: START + 3000 },
          { card: b64(cards[2] ?? new Uint8Array()), identity: old, rotations: 0, stored: START + 2000, replaced: START + 3000, by: "rotation" },
          { card: b64(cards[1] ?? new Uint8Array()), identity: old, rotations: 0, stored: START + 1000, replaced: START + 2000, by: "card" },
          { card: b64(cards[0] ?? new Uint8Array()), identity: old, rotations: 0, stored: START, replaced: START + 1000, by: "card" },
        ],
      },
    ]);
    expect(responseSchemas.list_cards.safeParse(answer.json).success).toBe(true);
    // In pages: `next` is the lowest epoch answered, with no `seq` when the page ends where an epoch does, and the cards below it follow.
    const page = await history(backend, ana.id, "?limit=2");
    expect(page.json).toEqual({ cards: cardsOf(answer).slice(0, 2), next: 3 });
    const rest = await history(backend, ana.id, below(3));
    expect(rest.json).toEqual({ cards: cardsOf(answer).slice(2) });
    expect((await history(backend, ana.id, "?before=1")).json).toEqual({ cards: [] });
    expect((await history(backend, b64(new Uint8Array(32).fill(0xee)))).json).toEqual({ cards: [] });
    for (const query of ["?limit=0", "?limit=101", "?before=x", "?after=1", "?seq=4", `${below(3)}&seq=0`]) {
      expect((await history(backend, ana.id, query)).status, query).toBe(400);
    }
  });

  it("pages through an epoch that holds several cards, by the last card's epoch and number: none missed, none twice", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a", { epochs: withPeers(1, 2) });
    await putLine(ana, first(ana));
    await putCard(ana, card(ana, 2));
    await post(ana, next(ana, { epochs: withPeers(1) }));
    // A line started over has its epoch's card published again: epoch 2 once, then epoch 1 five times, under 4 keys (rule 203's most),
    // each card's bytes its own.
    for (const [pad, salt] of ["a", "b", "c", "d", "a"].entries()) {
      backend.clock.now += 1000;
      await putLine(ana, first(ana));
      expect((await putCard(ana, card(ana, 1, { salt, pad }))).status).toBe(200);
    }
    const whole = cardsOf(await history(backend, ana.id));
    expect(whole).toHaveLength(6);
    expect(whole.map((each) => (each as { stored: number }).stored)).toEqual([START, START + 5000, START + 4000, START + 3000, START + 2000, START + 1000]);
    // A page of two ends inside epoch 1: the answer says where, and the next page goes on from exactly there.
    const one = await history(backend, ana.id, "?limit=2");
    expect(one.json).toMatchObject({ cards: whole.slice(0, 2), next: 1, seq: expect.any(Number) });
    expect(responseSchemas.list_cards.safeParse(one.json).success).toBe(true);
    const two = await history(backend, ana.id, `?limit=2&before=1&seq=${String(one.json?.seq)}`);
    expect(two.json).toMatchObject({ cards: whole.slice(2, 4), next: 1, seq: expect.any(Number) });
    expect(two.json?.seq).toBeLessThan(Number(one.json?.seq));
    // The last page ends with the history: no cursor.
    const three = await history(backend, ana.id, `?limit=2&before=1&seq=${String(two.json?.seq)}`);
    expect(three.json).toEqual({ cards: whole.slice(4) });
    // An epoch with more cards than `limit` is walked the same way, one card a page here.
    const walked: unknown[] = [];
    let query = "?limit=1";
    for (let pages = 0; pages < 10 && query !== ""; pages += 1) {
      const answer = await history(backend, ana.id, query);
      walked.push(...cardsOf(answer));
      const { next: epoch, seq } = (answer.json ?? {}) as { next?: number; seq?: number };
      query = epoch === undefined ? "" : `?limit=1&before=${epoch}${seq === undefined ? "" : `&seq=${seq}`}`;
    }
    expect(walked).toEqual(whole);
    // `before` alone is below the epoch: none of epoch 1's cards.
    expect((await history(backend, ana.id, "?before=1")).json).toEqual({ cards: [] });
    expect(cardsOf(await history(backend, ana.id, below(2)))).toEqual(whole.slice(1, 3));
  });

  it("is served to the review page alone: an app, the edge and the key-release Worker are refused, and get_person never serves a replaced card", async () => {
    const backend = await started();
    const { ana, cards } = await turned(backend);
    const target = `/v1/ops/people/${ana.id}/cards`;
    const app = await backend.send({ method: "GET", target, headers: [bearer(ana.who.token)] });
    expect(answered(app)).toEqual([403, refused("caller_not_allowed")]);
    for (const key of ["edge-1", "keyrelease-1"]) {
      const signed = await backend.send(serviceRequest(backend, { method: "GET", target, account: ana.account, key }));
      expect(answered(signed), key).toEqual([403, refused("caller_not_allowed")]);
    }
    const none = await startBackend({ devNames: NAMES, reviewKeys: false });
    backends.push(none);
    expect(answered(await review(none, "GET", target))).not.toEqual([200, expect.anything()]);
    ana.device = KEPT;
    expect((await getPerson(ana, ana.id)).json).toMatchObject({ card: b64(cards[3] ?? new Uint8Array()) });
  });

  it("deletes a replaced card, and a replaced line, 90 days after it was replaced, and never one that nothing replaced", async () => {
    const backend = await started();
    const { ana } = await turned(backend);
    backend.clock.now += 1000;
    ana.device = KEPT;
    const who = ana.who;
    expect((await putLine({ ...ana, who }, first(ana))).status).toBe(200);
    const replacedLast = backend.clock.now;
    // Cards replaced at START + 1000, + 2000, + 3000 and now; the line's two statements now.
    expect(await sweepPeople(backend.pool, START + 1000 + PERSON_LIMITS.keptMs - 1)).toBe(0);
    expect(await sweepPeople(backend.pool, START + 1000 + PERSON_LIMITS.keptMs)).toBe(1);
    expect(await storedCards(ana)).toHaveLength(3);
    expect(await sweepPeople(backend.pool, replacedLast + PERSON_LIMITS.keptMs - 1)).toBe(2);
    expect(await sweepPeople(backend.pool, replacedLast + PERSON_LIMITS.keptMs)).toBe(3);
    expect(await storedCards(ana)).toEqual([]);
    expect(await rows(backend, "SELECT gen, n FROM api.peer_lines WHERE user_id = $1", [ana.who.user])).toEqual([{ gen: 1, n: 0 }]);
    // What nothing replaced is kept while the account is.
    await backend.pool.query("INSERT INTO api.peer_cards (user_id, epoch, card, identity, rotations, stored) VALUES ($1, 5, $2, $3, 1, $4)", [
      ana.who.user,
      card(ana, 5),
      fakeIdentity(1),
      START,
    ]);
    expect(await sweepPeople(backend.pool, START + 10 * PERSON_LIMITS.keptMs)).toBe(0);
  });
});

describe("the purge and the person record (rule 121)", () => {
  it("removes the account's cards, its card history, its line and the line it replaced", async () => {
    const backend = await started({ deletionWaitMs: 60_000 });
    const ana = await owner(backend, "dev-a", { epochs: withPeers(1, 2) });
    await putLine(ana, first(ana));
    await putCard(ana, card(ana, 2));
    backend.clock.now += 1000;
    await putLine(ana, first(ana));
    await putCard(ana, card(ana, 2));
    const count = async (table: string) => (await rows(backend, `SELECT 1 FROM api.${table} WHERE user_id = $1`, [ana.who.user])).length;
    expect([await count("peer_cards"), await count("peer_lines")]).toEqual([2, 2]);
    expect((await write(ana, "POST", "/v1/deletion", undefined, { role: "biometric" })).status).toBe(200);
    backend.clock.now += 60_000;
    expect(await backend.purge()).toMatchObject({ purged: 1 });
    expect([await count("peer_cards"), await count("peer_lines")]).toEqual([0, 0]);
    expect(await rows(backend, "SELECT 1 FROM api.peer_cards")).toEqual([]);
    expect(await rows(backend, "SELECT 1 FROM api.peer_lines")).toEqual([]);
  });
});

describe("the limits a thief can't use up, and what a refusal costs", () => {
  it("counts a day's cards under the current identity: 20 before a rotation, a head's card is rate_limited, and the rotation's card is stored", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    for (let made = 0; made < PERSON_LIMITS.cardsPerDay; made += 1) {
      backend.clock.now += 1;
      expect((await putLine(ana, first(ana))).status).toBe(200);
      // Four keys, each published again: an epoch holds at most 4 (rule 203).
      expect((await putCard(ana, card(ana, 1, { salt: String(made % PERSON_LIMITS.keysPerEpoch), pad: made }))).status).toBe(200);
    }
    // The day's 20 are used up under this identity, by whoever held its root key: a head is stored all the same, and says why its card wasn't.
    expect((await post(ana, next(ana), { card: card(ana) })).json).toMatchObject({ seq: 1, card: "rate_limited" });
    expect(await storedHeads(ana)).toBe(2);
    // The rotation's own card is the new identity's first: the count starts again with it.
    const fresh = card(ana, 3, { rotations: 1 });
    expect((await post(ana, rotationHead(ana), { line: following(ana, "rotate"), card: fresh })).json).toMatchObject({ seq: 2, card: "stored" });
    expect((await getPerson(ana, ana.id)).json).toMatchObject({ card: b64(fresh) });
    expect(await storedCards(ana)).toHaveLength(21);
    // And a card the replaced identity signed is still refused for what it is, not counted against the new one.
    ana.device = KEPT;
    expect(answered(await putCard(ana, card(ana, 3)))).toEqual([400, refused("card_refused", "old_identity")]);
  });

  it("counts every put_line of an hour by the device that proved it, a refused one too: one device's spent count leaves another's whole", async () => {
    const backend = await started({ lineAttemptsPerHour: 3 });
    const laptop = deviceId(2);
    const ana = await owner(backend, "dev-a", { devices: [PHONE, laptop] });
    const ben = await owner(backend, "dev-b");
    for (const refuse of ["unknown_key", "bad_signature", "unknown_key"]) {
      expect(answered(await putLineRaw(ana, first(ana, { refuse })))).toEqual([400, refused("line_refused", refuse)]);
    }
    // The phone spent its hour: refused before the line is read, with the wait, whatever it sends.
    const spent = await putLineRaw(ana, first(ana));
    expect(answered(spent)).toEqual([429, refused("rate_limited")]);
    expect(spent.headers["retry-after"]).toBe("3600");
    expect(await storedLine(ana)).toEqual([]);
    // The person's other device has its own count, and so has another account's device of the same id.
    const other = { ...ana, device: laptop };
    expect((await putLine(other, first(ana))).status).toBe(200);
    expect((await putLine(ben, first(ben))).status).toBe(200);
    // A head, with its statement, is never refused by it.
    ana.line = other.line;
    expect((await post(ana, next(ana, { kind: "trusted", changesSet: true, devices: [PHONE, laptop] }), { line: following(ana, "set") })).status).toBe(200);
    backend.clock.now += 3_600_000;
    const who = await devSignIn(backend, "dev-a");
    backend.clock.now += 1;
    expect((await putLine({ ...ana, who }, first(ana))).status).toBe(200);
  });

  it("slides its hour by the minute, and forgets the keys whose counts have all left it", () => {
    const counts = new HourCounts(2);
    const minute = 60_000;
    expect([counts.add("a", START), counts.add("a", START), counts.add("a", START + 1)]).toEqual([1, 2, 3]);
    expect(counts.add("a", START + 59 * minute)).toBe(4);
    // With a limit of 3, the newest three counts are the one just made and two of the first minute's: they leave an hour after that minute.
    expect(counts.retryAfter("a", START + 59 * minute, 3)).toBe(60);
    expect(counts.retryAfter("a", START + 59 * minute, 1)).toBe(3600);
    expect(counts.retryAfter("nobody", START, 3)).toBe(1);
    // Sixty minutes on, the first minute's three have left the hour.
    expect(counts.add("a", START + 60 * minute)).toBe(2);
    expect(counts.add("b", START + 60 * minute)).toBe(1);
    expect(counts.add("c", START + 60 * minute)).toBe(1);
    expect(counts.size).toBe(3);
    // Past the keys it keeps, a later minute's count drops every key that counted nothing this hour.
    expect(counts.add("d", START + 121 * minute)).toBe(1);
    expect(counts.size).toBe(1);
    expect(counts.add("a", START + 121 * minute)).toBe(1);
  });

  it("relates two accounts by their rows past the invite's 90 days, after the sweep deleted it: the invite no longer relates anyone", async () => {
    const backend = await started();
    const { ana, ben } = await invitedPair(backend);
    backend.clock.now = START + INVITE_LIMITS.keptMs;
    expect(await sweepPeople(backend.pool, backend.clock.now)).toBeGreaterThan(0);
    expect(await rows(backend, "SELECT 1 FROM api.invites")).toHaveLength(0);
    const late = { ...ben, who: await devSignIn(backend, "dev-b") };
    expect((await getPerson(late, ana.id)).status).toBe(200);
    const anaLate = { ...ana, who: await devSignIn(backend, "dev-a") };
    expect((await getPerson(anaLate, ben.id)).status).toBe(200);
    // Both rows gone, the two are unrelated, whatever an invite once said.
    await backend.pool.query("DELETE FROM api.contacts");
    expect(answered(await getPerson(late, ana.id))).toEqual(UNKNOWN);
  });
});

describe("a device change with a line (rule 22; crypto objects rule 331, step 3)", () => {
  const Laptop = deviceId(2);
  /** The heads that add the laptop and take it out again, each approved with the phone's trusted key. */
  const adding = (person: Owner) => changeHead(person, { devices: [PHONE, Laptop], changesSet: true });
  const removing = (person: Owner) => changeHead(person, { devices: [PHONE], changesSet: true });

  it.each([
    { what: "a device a trusted key added", listed: [PHONE], made: adding },
    { what: "the removal of one whose key is trusted", listed: [PHONE, Laptop], made: removing },
  ])("takes $what with its statement alone, and stores nothing when it refuses", async ({ listed, made }) => {
    const backend = await started();
    const ana = await owner(backend, "dev-a", { devices: listed });
    await putLine(ana, first(ana));
    const head = made(ana);
    expect(answered(await post(ana, head))).toEqual([400, refused("bundle_refused", "line_missing")]);
    const unsigned = following(ana, "set", { refuse: "unknown_key" });
    expect(answered(await post(ana, head, { line: unsigned }))).toEqual([400, refused("bundle_refused", "unknown_key")]);
    expect([await storedHeads(ana), (await storedLine(ana)).length]).toEqual([1, 1]);
    expect((await post(ana, head, { line: following(ana, "set") })).status).toBe(200);
    expect([await storedHeads(ana), (await storedLine(ana)).length]).toEqual([2, 2]);
  });

  it("refuses a line with a device change that moves nothing once the chain took it, and the held chain is the stored one again", async () => {
    const core = new FakeCore();
    const backend = await started({ core });
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    const untrusted = changeHead(ana, { devices: [PHONE, Laptop] });
    const opened = core.headsOpened;
    for (let again = 0; again < 3; again += 1) {
      expect(answered(await post(ana, untrusted, { line: following(ana, "set") }))).toEqual([400, refused("invalid_request")]);
    }
    expect([await storedHeads(ana), (await storedLine(ana)).length]).toEqual([1, 1]);
    // Another head at the same place lands, on a chain that holds nothing of the refused one: each use after a refusal opened the stored chain again.
    const other = next(ana, { salt: "another head" });
    expect((await post(ana, other)).status).toBe(200);
    expect(core.headsOpened).toBe(opened + 3);
    expect((await post(ana, changeHead(ana, { devices: [PHONE, Laptop] }))).status).toBe(200);
    expect(core.headsOpened).toBe(opened + 3);
    expect([await storedHeads(ana), (await storedLine(ana)).length]).toEqual([3, 1]);
  });

  it("takes device changes with no statement on an account that has no line, and a statement that isn't a first one has none to follow", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const orphan = fakeStatement({ account: ana.id, n: 1, step: "set", seq: 1, at: backend.clock.now, prev: b64(new Uint8Array(32)) });
    expect(answered(await post(ana, adding(ana), { line: orphan }))).toEqual([400, refused("bundle_refused", "line_broken")]);
    expect((await post(ana, adding(ana))).status).toBe(200);
    expect((await post(ana, removing(ana))).status).toBe(200);
    expect([await storedHeads(ana), await storedLine(ana)]).toEqual([3, []]);
  });

  it("refuses a line with a home head that changes no device before the chain takes it, and takes the head alone", async () => {
    const core = new FakeCore();
    const backend = await started({ core });
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    expect((await post(ana, next(ana))).status).toBe(200);
    const opened = core.headsOpened;
    const home = next(ana, { home: PHONE });
    expect(answered(await post(ana, home, { line: following(ana, "set") }))).toEqual([400, refused("invalid_request")]);
    expect((await post(ana, home)).status).toBe(200);
    expect(core.headsOpened).toBe(opened);
    expect([await storedHeads(ana), (await storedLine(ana)).length]).toEqual([3, 1]);
  });
});

describe("a head's line and card at the edges (rule 22)", () => {
  it("refuses a plain head sent with a line before the chain takes it: the held chain is not opened again", async () => {
    const core = new FakeCore();
    const backend = await started({ core });
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    expect((await post(ana, next(ana))).status).toBe(200);
    const opened = core.headsOpened;
    const plain = next(ana);
    expect(answered(await post(ana, plain, { line: following(ana, "set") }))).toEqual([400, refused("invalid_request")]);
    expect(await storedHeads(ana)).toBe(2);
    expect((await post(ana, plain)).status).toBe(200);
    expect((await post(ana, next(ana))).status).toBe(200);
    expect(core.headsOpened).toBe(opened);
    expect(await storedLine(ana)).toHaveLength(1);
  });

  it("reads no line of a head it holds already: sent again with another statement, it is answered as before and the line is as it was", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    const head = setHead(ana);
    const statement = following(ana, "set");
    const stored = await post(ana, head, { line: statement });
    expect(stored.status).toBe(200);
    const before = await storedLine(ana);
    for (const other of [new TextEncoder().encode("no statement"), following(ana, "set", { refuse: "bad_signature" }), first(ana)]) {
      expect(answered(await post(ana, head, { line: other }))).toEqual([200, stored.json]);
    }
    expect(answered(await post(ana, head))).toEqual([200, stored.json]);
    expect(await storedLine(ana)).toEqual(before);
    expect(await storedHeads(ana)).toBe(2);
  });

  it("stores, on a head sent again, a card that was refused the first time", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    const head = next(ana);
    // No line yet: the head is stored, and its card is not.
    expect((await post(ana, head, { card: card(ana) })).json).toMatchObject({ seq: 1, card: "no_line" });
    await putLine(ana, first(ana));
    expect((await post(ana, head, { card: card(ana) })).json).toMatchObject({ seq: 1, card: "stored" });
    expect(await storedCards(ana)).toHaveLength(1);
  });

  it("answers a held head's card with the chain's own refusal when the stored chain no longer verifies", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    // A head the core refuses, stored as nothing the backend runs would store it.
    const bad = next(ana, { refuse: "bad_signature" });
    await backend.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, 1, $2, $3, $4)", [
      ana.who.user,
      fakeHeadId(bad),
      bad,
      backend.clock.now,
    ]);
    const genesis = ana.heads[0] ?? new Uint8Array();
    const answer = await post(ana, genesis, { card: card(ana) });
    expect(answered(answer)).toEqual([200, { seq: 0, id: b64(fakeHeadId(genesis)), card: "bad_signature" }]);
    expect(await storedCards(ana)).toEqual([]);
  });

  it("holds at most 1 MiB of statements in a line: the statement that would pass it is line_full, and neither it nor its head is stored", async () => {
    const backend = await started();
    const ana = await owner(backend, "dev-a");
    await putLine(ana, first(ana));
    // Statements near their 2048 bytes, stored until one more would pass the cap.
    let held = ana.line[0]?.length ?? 0;
    while (held + following(ana, "set", { seq: 1, pad: 1700 }).length <= LINE_MAX_BYTES) {
      await lengthen(ana, ana.line.length, 1700);
      held += ana.line.at(-1)?.length ?? 0;
    }
    const kept = ana.line.length;
    const statement = following(ana, "set", { seq: 1, pad: 1700 });
    expect(held).toBeLessThanOrEqual(LINE_MAX_BYTES);
    expect(held + statement.length).toBeGreaterThan(LINE_MAX_BYTES);
    expect(answered(await post(ana, setHead(ana), { line: statement }))).toEqual([400, refused("bundle_refused", "line_full")]);
    expect(await storedHeads(ana)).toBe(1);
    expect(await storedLine(ana)).toHaveLength(kept);
  });
});
