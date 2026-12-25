// The person record at the backend with the real crypto core (rules 203, 204, 206 and 209, and rule 22 as 1.54 amends it): the chain, the
// line statements and the cards are the peers vectors' own (docs/specs/crypto-objects-peers/v1.vectors.json), since a card and a statement
// are signed only on a full device and the WebAssembly module signs neither. What the fake core can't show is here: the core's own word on a
// real card and a real statement, the backend's clock reaching the core, and a record as served passing a contact's check. The heads go
// over HTTP, as a device posts them, all but the rotation head and the head after it: each names a new recovery wrap, which rule 196 wants
// sent with it, and the vectors hold that wrap's id alone. So those two are stored as another replica would have stored them, and what
// `post_bundle_head` does with a head's `line` and `card` runs on them as the route runs it (`wrapped`, below): the same checks in the same
// transaction, without the route around them, which person-record.test.ts covers with the fake core. `put_line` and `put_card` are called as their handlers, past
// rule 10: their request proof needs a device key the vectors don't hold, and person-record.test.ts covers the proof. The backend runs no
// loop mode: lab and the default mode take these the same way.
import { readFileSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorCase, vectorFilePath } from "@sylo/vectors/vectors";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Core } from "../core.ts";
import { bearer, devSignIn, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore } from "../test/core.ts";
import type { Answer } from "./answers.ts";
import { ChainCache, type StoredChain } from "./chains.ts";
import { type CardOutcome, checkHeadLine, markRotated, putCard, putLine, storeHeadLine, takeCard } from "./person-record.ts";
import type { RouteContext } from "./pipeline.ts";

const repoRoot = new URL("../../../../", import.meta.url);
const cases = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-peers", 1), repoRoot), "utf8"), "crypto-objects-peers", 1).cases;

function vector(id: string): VectorCase {
  const found = cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`the peers vectors have no ${id}`);
  }
  return found;
}

function list(id: string, name: string): Uint8Array[] {
  return vector(id)
    .inputs.array(name)
    .map((each) => {
      if (!(each instanceof Uint8Array)) {
        throw new Error(`${id}: ${name} holds what isn't bytes`);
      }
      return each;
    });
}

/** The id of the line's tip a case that passes expects. */
function tipOf(id: string): string {
  const found = vector(id);
  if ("error" in found) {
    throw new Error(`${id} is a refusal: it expects no tip`);
  }
  return encodeBase64url(found.expected.bytes("line"));
}

/** The one new statement of a line case, and the card of a card case. */
const statementOf = (id: string): Uint8Array => list(id, "statements")[0] ?? new Uint8Array();
const cardOf = (id: string): Uint8Array => vector(id).inputs.bytes("card");

// The vectors' one chain: a genesis, two heads that change the trusted set, a plain head, a rotation, and a head that changes the set again.
const HEADS = list("verify-own-line-whole", "heads");
// Its line: the first statement, a `set` statement for each of heads 1 and 2, the handoff of head 4, and head 5's `set` statement.
const LINE = list("verify-own-line-whole", "held");
// Another chain from the same genesis, whose heads carry a device change and no `signers`: a device the phone's trusted key approved, its removal by
// that key, and one the phone's passcode key approved, which moves nothing. Its line: the first statement and a `set` statement for each of the first two.
const DEVICE_HEADS = list("verify-own-line-device-approved-by-passcode", "heads");
const DEVICE_LINE = list("verify-own-line-device-approved-by-passcode", "held");
/** When the vectors' first statement says it was signed: two minutes after the latest clock that refuses it. */
const FIRST_AT = vector("verify-own-line-first-ahead").inputs.integer("now") + 120_001;
/** The earliest clock that takes the vectors' statement that starts the line over. */
const OVER_NOW = vector("verify-own-line-start-over-clock").inputs.integer("now");

let backend: TestBackend;
let core: Core;
let chains: ChainCache;

beforeAll(async () => {
  core = await realCore();
  backend = await startBackend({ core });
  chains = new ChainCache(core);
});
afterAll(() => backend.close());

// The vectors' chain is one account's, and an account is one user's: each test starts from no user.
beforeEach(async () => {
  await backend.pool.query("TRUNCATE api.users, api.bundle_heads, api.devices, api.sessions, api.email_codes CASCADE");
});

interface Started {
  readonly user: SignedIn;
  readonly account: Uint8Array;
}

/** Signs in naming the vectors' genesis identity, as the device that made it would, and posts the genesis. */
async function started(): Promise<Started> {
  const [genesis = new Uint8Array()] = HEADS;
  const decoded = core.decodeBundleHead(genesis);
  if (!decoded.ok) {
    throw new Error("the vectors' genesis doesn't decode");
  }
  const user = await devSignIn(backend, "dev-test", { identity: decoded.identity });
  const answer = await post(user, genesis);
  if (answer.status !== 200) {
    throw new Error(`the vectors' genesis answered ${answer.status} ${JSON.stringify(answer.json)}`);
  }
  const { rows } = await backend.pool.query("SELECT account FROM api.users WHERE id = $1", [user.user]);
  return { user, account: new Uint8Array(rows[0].account) };
}

function post(user: SignedIn, head: Uint8Array, more: { readonly line?: Uint8Array; readonly card?: Uint8Array } = {}): Promise<RawAnswer> {
  const body = {
    head: encodeBase64url(head),
    ...(more.line === undefined ? {} : { line: encodeBase64url(more.line) }),
    ...(more.card === undefined ? {} : { card: encodeBase64url(more.card) }),
  };
  return backend.send(json("POST", "/v1/bundle", body, [bearer(user.token)]));
}

// What a handler reads of a request rule 10 passed: whose it is, its decoded body, the device that proved it and the backend's clock.
function context(person: Started, body: unknown, now: number): RouteContext {
  return { user: { id: person.user.user, account: person.account }, body, now, proof: { device: new Uint8Array(16) } } as unknown as RouteContext;
}

const line = (person: Started, statement: Uint8Array, now = backend.clock.now): Promise<Answer> =>
  putLine({ pool: backend.pool, core, chains })(context(person, { statement }, now));
const card = (person: Started, bytes: Uint8Array, now = backend.clock.now): Promise<Answer> =>
  putCard({ pool: backend.pool, core, chains })(context(person, { card: bytes }, now));

/** The rotation head's place in the vectors' chain. */
const ROTATION = 4;

const rotate = (person: Started, more: { readonly line?: Uint8Array; readonly card?: Uint8Array } = {}) => wrapped(person, ROTATION, more);

/**
 * A head of the vectors that names a new recovery wrap, with what came with it, as `post_bundle_head` takes them once the chain took the
 * head and rule 196 passed: in one transaction holding the account's row, the statement checked against the chain with the head and the line
 * held, the head and the statement stored, for a rotation head the card before marked replaced, and the card checked and stored. A refusal
 * stores nothing.
 */
async function wrapped(person: Started, seq: number, more: { readonly line?: Uint8Array; readonly card?: Uint8Array } = {}): Promise<Record<string, unknown>> {
  const userId = person.user.user;
  const now = backend.clock.now;
  const head = HEADS[seq] ?? new Uint8Array();
  const opened = await core.verifyBundle(HEADS.slice(0, seq + 1), null);
  if (!opened.ok) {
    throw new Error(`the vectors' chain doesn't verify through its head ${seq}`);
  }
  const client = await backend.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [userId]);
    await client.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, $5)", [userId, seq, opened.head, head, now]);
    if (seq === ROTATION) {
      await client.query("UPDATE api.users SET chain_rotated = $2 WHERE id = $1", [userId, now]);
    }
    const answer = await chains.with(client, userId, (held) => {
      if (held === undefined || !held.ok) {
        throw new Error("the stored chain doesn't open with the head");
      }
      return settled(client, held.chain, { userId, seq, now, ...more });
    });
    await client.query("error" in answer ? "ROLLBACK" : "COMMIT");
    return answer;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// What `post_bundle_head` does with a stored head's `line` and `card`, in its order (bundle.ts, `storeNext`).
async function settled(
  client: pg.PoolClient,
  chain: StoredChain,
  sent: { readonly userId: string; readonly seq: number; readonly now: number; readonly line?: Uint8Array; readonly card?: Uint8Array },
): Promise<Record<string, unknown>> {
  const { userId, seq, now } = sent;
  const lined = await checkHeadLine(client, core, chain, { userId, seq, statement: sent.line ?? null, now });
  if ("status" in lined) {
    return lined.body;
  }
  if (lined.taken !== null) {
    await storeHeadLine(client, userId, lined.taken, now);
  }
  if (seq === ROTATION) {
    await markRotated(client, userId, now);
  }
  if (sent.card === undefined) {
    return { seq };
  }
  return { seq, card: cardWord(await takeCard(client, chain, core, { userId, bytes: sent.card, now })) };
}

// What the route's answer says of a card (rule 22): `stored`, or the code that refused it.
function cardWord(outcome: CardOutcome): string {
  if (outcome.ok) {
    return "stored";
  }
  return outcome.code === "card_refused" ? outcome.detail : outcome.code;
}

/** The account with its line begun and the chain's first `upTo` heads after the genesis stored, each with the statement that states it. */
async function through(upTo: number): Promise<Started> {
  const person = await started();
  expect((await line(person, LINE[0] ?? new Uint8Array())).status).toBe(200);
  // Head 3 is a plain head: it comes with no statement.
  const statements = [undefined, LINE[1], LINE[2], undefined, LINE[3], LINE[4]];
  for (let seq = 1; seq <= upTo; seq += 1) {
    const statement = statements[seq];
    const sent = statement === undefined ? {} : { line: statement };
    const answer = seq >= ROTATION ? await wrapped(person, seq, sent) : ((await post(person.user, HEADS[seq] ?? new Uint8Array(), sent)).json ?? {});
    if (answer.seq !== seq) {
      throw new Error(`head ${seq} of the vectors answered ${JSON.stringify(answer)}`);
    }
  }
  return person;
}

const refused = (code: string, detail: string) => ({ error: code, detail });
const count = async (table: string): Promise<number> => (await backend.pool.query(`SELECT 1 FROM api.${table}`)).rows.length;

async function record(person: Started, n?: number): Promise<Record<string, unknown>> {
  const target = `/v1/people/${encodeBase64url(person.account)}${n === undefined ? "" : `?n=${n}`}`;
  const answer = await backend.send({ method: "GET", target, headers: [bearer(person.user.token)] });
  expect(answer.status).toBe(200);
  return answer.json ?? {};
}

const decoded = (text: unknown): Uint8Array => new Uint8Array(Buffer.from(String(text), "base64url"));

describe("the line, checked by the real core with the backend's clock", () => {
  it("begins with a first statement a trusted signer signed, and refuses one a key outside the set signed and another account's", async () => {
    const person = await started();
    expect((await line(person, statementOf("verify-own-line-first-untrusted"))).body).toEqual(refused("line_refused", "unknown_key"));
    expect((await line(person, statementOf("verify-own-line-wrong-account"))).body).toEqual(refused("line_refused", "wrong_account"));
    expect((await line(person, new Uint8Array([1]))).body).toMatchObject({ error: "line_refused" });
    expect(await count("peer_lines")).toBe(0);
    const [first = new Uint8Array()] = LINE;
    const answer = await line(person, first);
    expect(answer.body).toEqual({ n: 0, line: tipOf("verify-own-line-first") });
    expect(await record(person)).toEqual({ account: encodeBase64url(person.account), first: encodeBase64url(first), line: [] });
  });

  it("refuses a first statement signed more than two minutes ahead of the backend's clock, and takes it at two minutes", async () => {
    const person = await started();
    const [first = new Uint8Array()] = LINE;
    expect((await line(person, first, FIRST_AT - 120_001)).body).toEqual(refused("line_refused", "not_yet_valid"));
    expect(await count("peer_lines")).toBe(0);
    expect((await line(person, first, FIRST_AT - 120_000)).status).toBe(200);
  });

  it("refuses a `set` statement sent alone as line_mismatch, with no line held and with one", async () => {
    const person = await started();
    expect((await line(person, LINE[1] ?? new Uint8Array())).body).toEqual(refused("line_refused", "line_mismatch"));
    expect((await line(person, LINE[0] ?? new Uint8Array())).status).toBe(200);
    expect((await line(person, LINE[1] ?? new Uint8Array())).body).toEqual(refused("line_refused", "line_mismatch"));
    expect((await line(person, LINE[3] ?? new Uint8Array())).body).toEqual(refused("line_refused", "line_mismatch"));
    expect(await count("peer_lines")).toBe(1);
  });

  it("takes a head that changes the trusted set only with the statement that states it, and stores both or neither", async () => {
    const person = await through(0);
    const [, head = new Uint8Array(), second = new Uint8Array()] = HEADS;
    expect((await post(person.user, head)).json).toEqual(refused("bundle_refused", "line_missing"));
    const wrong: [string, Uint8Array, string][] = [
      ["a signature that doesn't verify", statementOf("verify-own-line-bad-signature"), "bad_signature"],
      ["another set than the chain's", statementOf("verify-own-line-other-set"), "line_mismatch"],
      ["a statement that doesn't follow the line held", LINE[2] ?? new Uint8Array(), "line_broken"],
      ["a first statement", statementOf("verify-own-line-first-mid-chain"), "line_mismatch"],
    ];
    for (const [what, statement, detail] of wrong) {
      expect((await post(person.user, head, { line: statement })).json, what).toEqual(refused("bundle_refused", detail));
    }
    expect([await count("bundle_heads"), await count("peer_lines")]).toEqual([1, 1]);
    expect((await post(person.user, head, { line: LINE[1] ?? new Uint8Array() })).json).toMatchObject({ seq: 1 });
    expect((await post(person.user, second, { line: LINE[2] ?? new Uint8Array() })).json).toMatchObject({ seq: 2 });
    expect([await count("bundle_heads"), await count("peer_lines")]).toEqual([3, 3]);
    // The statement without its head: the line would run ahead of the chain.
    expect((await line(person, LINE[3] ?? new Uint8Array())).body).toEqual(refused("line_refused", "line_mismatch"));
  });

  it("takes a plain head with no statement, and refuses a statement sent with one", async () => {
    const person = await through(2);
    const plain = HEADS[3] ?? new Uint8Array();
    const sent = await post(person.user, plain, { line: LINE[3] ?? new Uint8Array() });
    expect([sent.status, sent.json]).toEqual([400, { error: "invalid_request" }]);
    expect(await count("bundle_heads")).toBe(3);
    expect((await post(person.user, plain)).json).toMatchObject({ seq: 3 });
    expect(await count("peer_lines")).toBe(3);
  });

  it("takes a second device a trusted key approved, and its removal, only with the statement of each, and stores both or neither", async () => {
    const person = await started();
    expect((await line(person, DEVICE_LINE[0] ?? new Uint8Array())).status).toBe(200);
    for (const seq of [1, 2]) {
      const head = DEVICE_HEADS[seq] ?? new Uint8Array();
      const [mine = new Uint8Array(), others = new Uint8Array()] = [DEVICE_LINE[seq], DEVICE_LINE[3 - seq]];
      const what = `head ${seq}`;
      expect((await post(person.user, head)).json, what).toEqual(refused("bundle_refused", "line_missing"));
      expect((await post(person.user, head, { line: others })).json, what).toEqual(refused("bundle_refused", "line_broken"));
      expect([await count("bundle_heads"), await count("peer_lines")], what).toEqual([seq, seq]);
      expect((await post(person.user, head, { line: mine })).json, what).toMatchObject({ seq });
      expect([await count("bundle_heads"), await count("peer_lines")], what).toEqual([seq + 1, seq + 1]);
    }
    expect((await record(person)).line).toEqual(DEVICE_LINE.slice(1).map(encodeBase64url));
  });

  it("refuses a statement with a device a passcode key approved, which moves no trusted set, and then takes that head alone", async () => {
    const person = await started();
    expect((await line(person, DEVICE_LINE[0] ?? new Uint8Array())).status).toBe(200);
    for (const seq of [1, 2]) {
      expect((await post(person.user, DEVICE_HEADS[seq] ?? new Uint8Array(), { line: DEVICE_LINE[seq] ?? new Uint8Array() })).status).toBe(200);
    }
    const head = DEVICE_HEADS[3] ?? new Uint8Array();
    for (const said of [statementOf("verify-own-line-device-approved-by-passcode-stated"), DEVICE_LINE[2] ?? new Uint8Array(), new Uint8Array([1])]) {
      const sent = await post(person.user, head, { line: said });
      expect([sent.status, sent.json]).toEqual([400, { error: "invalid_request" }]);
    }
    expect([await count("bundle_heads"), await count("peer_lines")]).toEqual([3, 3]);
    // Each refusal came after the core's chain took the head: the next use holds the stored chain again, or this head would follow itself.
    expect((await post(person.user, head)).json).toMatchObject({ seq: 3 });
    expect([await count("bundle_heads"), await count("peer_lines")]).toEqual([4, 3]);
  });

  it("takes the same device changes with no statement on an account that has no line", async () => {
    const person = await started();
    const first = DEVICE_HEADS[1] ?? new Uint8Array();
    expect((await post(person.user, first, { line: DEVICE_LINE[1] ?? new Uint8Array() })).json).toEqual(refused("bundle_refused", "line_broken"));
    for (const [seq, head] of DEVICE_HEADS.entries()) {
      expect((await post(person.user, head)).json, `head ${seq}`).toMatchObject({ seq });
    }
    expect([await count("bundle_heads"), await count("peer_lines")]).toEqual([4, 0]);
  });

  it("starts the line over only with a later first statement, by the backend's clock, and puts no replaced line back", async () => {
    const person = await through(5);
    expect(await count("peer_lines")).toBe(5);
    const over = statementOf("verify-own-line-start-over");
    // Each of these is a first statement the chain's trusted signer signed for its last head; only the time is wrong.
    expect((await line(person, statementOf("verify-own-line-start-over-same-at"), OVER_NOW)).body).toEqual(refused("line_refused", "stale_line"));
    expect((await line(person, statementOf("verify-own-line-start-over-earlier"), OVER_NOW)).body).toEqual(refused("line_refused", "stale_line"));
    expect((await line(person, over, OVER_NOW - 1)).body).toEqual(refused("line_refused", "not_yet_valid"));
    // The held statement 0 sent again is a retry, answered with the line's tip, and starts nothing over.
    expect((await line(person, LINE[0] ?? new Uint8Array(), OVER_NOW)).body).toMatchObject({ n: 4 });
    // A first statement that states a head the chain has moved past, and one the identity key signed, which is no trusted signer's.
    expect((await line(person, statementOf("verify-own-line-start-over-stale"), OVER_NOW)).body).toEqual(refused("line_refused", "line_mismatch"));
    expect((await line(person, statementOf("verify-own-line-first-by-identity"), OVER_NOW)).body).toEqual(refused("line_refused", "unknown_key"));
    expect((await backend.pool.query("SELECT 1 FROM api.peer_lines WHERE replaced IS NOT NULL")).rows).toEqual([]);
    const answer = await line(person, over, OVER_NOW);
    expect(answer.body).toEqual({ n: 0, line: tipOf("verify-own-line-start-over") });
    expect((await backend.pool.query("SELECT gen, n, replaced FROM api.peer_lines ORDER BY gen, n")).rows).toEqual([
      ...[0, 1, 2, 3, 4].map((n) => ({ gen: 0, n, replaced: OVER_NOW })),
      { gen: 1, n: 0, replaced: null },
    ]);
    // An older statement 0 sent again, which still matches the chain's last head, is refused: a line is only ever replaced by a later one.
    expect((await line(person, statementOf("verify-own-line-start-over-replay"), OVER_NOW)).body).toEqual(refused("line_refused", "stale_line"));
    expect(await record(person, 7)).toEqual({ account: encodeBase64url(person.account), first: encodeBase64url(over), line: [] });
  });
});

describe("the card and a rotation, checked by the real core", () => {
  it("stores the card of the newest epoch the current identity signed, and refuses the others with the core's code", async () => {
    const person = await through(3);
    const wrong: [string, string][] = [
      ["verify-own-card-wrong-account", "wrong_account"],
      ["verify-own-card-bad-signature", "bad_signature"],
      ["verify-own-card-spk-no-key", "invalid_key"],
      ["verify-own-card-epoch-unlisted", "key_mismatch"],
      ["verify-own-card-other-pk", "key_mismatch"],
      ["verify-own-card-malformed", "malformed"],
    ];
    for (const [id, detail] of wrong) {
      expect((await card(person, cardOf(id))).body, id).toEqual(refused("card_refused", detail));
    }
    // A card of an older epoch verifies on the chain, and is not the highest writable one.
    expect((await card(person, cardOf("verify-own-card-older-epoch"))).body).toEqual(refused("card_refused", "not_writable"));
    expect(await count("peer_cards")).toBe(0);
    const taken = cardOf("verify-own-card-taken");
    expect((await card(person, taken)).body).toEqual({ epoch: 2, at: backend.clock.now });
    const served = await record(person);
    expect(served.card).toBe(encodeBase64url(taken));
    // What the backend serves passes a contact's own check (crypto objects rule 350), which takes none of it on the backend's word.
    const crypto = await instance("local");
    const checked = crypto.verifyPerson({
      contact: person.account,
      first: decoded(served.first),
      line: (served.line as unknown[]).map(decoded),
      card: decoded(served.card),
      pin: null,
      firstId: null,
      handoffs: true,
    });
    expect(checked).toMatchObject({ ok: true, moved: false, n: 2, rotations: 0, card: { epoch: 2 } });
  });

  it("refuses a rotation head with no handoff on an account that has a line, and one whose handoff says what the chain doesn't", async () => {
    const person = await through(3);
    expect(await rotate(person)).toEqual(refused("bundle_refused", "line_missing"));
    expect(await rotate(person, { line: statementOf("verify-own-line-other-floor") })).toEqual(refused("bundle_refused", "line_mismatch"));
    expect(await rotate(person, { line: statementOf("verify-own-line-handoff-raw-id") })).toEqual(refused("bundle_refused", "line_mismatch"));
    expect(await rotate(person, { line: statementOf("verify-own-line-handoff-plain-head") })).toEqual(refused("bundle_refused", "line_mismatch"));
    expect(await rotate(person, { line: LINE[4] ?? new Uint8Array() })).toEqual(refused("bundle_refused", "line_broken"));
    expect([await count("bundle_heads"), await count("peer_lines")]).toEqual([4, 3]);
    expect((await backend.pool.query("SELECT chain_rotated FROM api.users")).rows).toEqual([{ chain_rotated: null }]);
  });

  it("stores a rotation head with its handoff and its new card in one step, and serves no card of the identity it replaced", async () => {
    const person = await through(3);
    const old = cardOf("verify-own-card-taken");
    expect((await card(person, old)).status).toBe(200);
    backend.clock.now += 5000;
    const fresh = cardOf("verify-own-card-rotated");
    expect(await rotate(person, { line: LINE[3] ?? new Uint8Array(), card: fresh })).toEqual({ seq: 4, card: "stored" });
    const { rows } = await backend.pool.query("SELECT epoch, card, rotations, replaced, by FROM api.peer_cards ORDER BY seq");
    expect(rows).toEqual([
      { epoch: 2, card: Buffer.from(old), rotations: 0, replaced: backend.clock.now, by: "rotation" },
      { epoch: 3, card: Buffer.from(fresh), rotations: 1, replaced: null, by: null },
    ]);
    // The replaced identity's card is refused for good, and so is the new identity's card of an epoch below the rotation epoch.
    expect((await card(person, old)).body).toEqual(refused("card_refused", "old_identity"));
    expect((await card(person, cardOf("verify-own-card-rotated-epoch"))).body).toEqual(refused("card_refused", "rotated_epoch"));
    const served = await record(person, 0);
    expect(served).toMatchObject({ card: encodeBase64url(fresh), at: backend.clock.now });
    // A contact walks the handoff to the new identity from the line as served, and the new card passes under it.
    const crypto = await instance("local");
    const walked = crypto.verifyPerson({
      contact: person.account,
      first: decoded(served.first),
      line: (served.line as unknown[]).map(decoded).slice(1),
      card: decoded(served.card),
      pin: null,
      firstId: null,
      handoffs: true,
    });
    expect(walked).toMatchObject({ ok: true, moved: false, n: 3, rotations: 1, card: { epoch: 3 } });
    backend.clock.now -= 5000;
  });

  it("stores the rotation head when the card that came with it is the replaced identity's, and serves the line and no card", async () => {
    const person = await through(3);
    const old = cardOf("verify-own-card-taken");
    expect((await card(person, old)).status).toBe(200);
    expect(await rotate(person, { line: LINE[3] ?? new Uint8Array(), card: old })).toEqual({ seq: 4, card: "old_identity" });
    const served = await record(person);
    expect(served.card).toBeUndefined();
    expect(served.line).toEqual([LINE[1], LINE[2], LINE[3]].map((each) => encodeBase64url(each ?? new Uint8Array())));
    // The card sent after, as `put_card` takes it.
    expect((await card(person, cardOf("verify-own-card-rotated"))).body).toMatchObject({ epoch: 3 });
  });
});
