// Talk cards at the backend with the real crypto core (backend API rule 236; crypto objects rules 375 and 376): the chain and the cards are
// the talk vectors' own (docs/specs/crypto-objects-talk/v1.vectors.json), since only a full device signs either. What the fake core can't
// show is here: the core's own word on real cards reaching the route's codes in the rule's order, and a card as served passing the check the
// account's devices make of it. The genesis goes over HTTP; the heads after it are stored as another replica would have stored them, and
// `put_talk_card` is called as its handler, past rule 10: both need keys the vectors don't hold, and talk-cards.test.ts covers the rest.
import { readFileSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorCase, vectorFilePath } from "@sylo/vectors/vectors";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Core } from "../core.ts";
import { bearer, devSignIn, json, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore } from "../test/core.ts";
import { giveLine } from "../test/people.ts";
import type { Answer } from "./answers.ts";
import { ChainCache } from "./chains.ts";
import { markRotated } from "./person-record.ts";
import type { RouteContext } from "./pipeline.ts";
import { putTalkCard } from "./talk-cards.ts";

const SPEC = "crypto-objects-talk";
const repoRoot = new URL("../../../../", import.meta.url);
const cases = parseVectorFile(readFileSync(new URL(vectorFilePath(SPEC, 1), repoRoot), "utf8"), SPEC, 1).cases;

function vector(id: string): VectorCase {
  const found = cases.find((each) => each.id === `verify-own-talk-card-${id}`);
  if (found === undefined) {
    throw new Error(`the talk vectors have no ${id}`);
  }
  return found;
}

const cardOf = (id: string): Uint8Array => vector(id).inputs.bytes("card");
function headsOf(id: string): Uint8Array[] {
  return vector(id)
    .inputs.array("heads")
    .map((head) => {
      if (!(head instanceof Uint8Array)) {
        throw new Error(`${id}: a head that isn't bytes`);
      }
      return head;
    });
}

/** What the core reads of a card the vectors take: its count of rotations and its number. */
function readOf(id: string): { readonly rotations: number; readonly n: number } {
  const found = vector(id);
  if ("error" in found) {
    throw new Error(`${id} is a refusal`);
  }
  return { rotations: found.expected.integer("rotations"), n: found.expected.integer("n") };
}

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

/** The account of the vectors' chain with a line, and the chain stored through the last of `heads`. */
async function started(heads: readonly Uint8Array[]): Promise<Started> {
  const [genesis = new Uint8Array()] = heads;
  const decoded = core.decodeBundleHead(genesis);
  if (!decoded.ok) {
    throw new Error("the vectors' genesis doesn't decode");
  }
  const user = await devSignIn(backend, "dev-test", { identity: decoded.identity });
  expect((await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(genesis) }, [bearer(user.token)]))).status).toBe(200);
  const { rows } = await backend.pool.query("SELECT account FROM api.users WHERE id = $1", [user.user]);
  const person = { user, account: new Uint8Array(rows[0].account) };
  await giveLine(backend, user);
  await store(person, heads, 1);
  return person;
}

/** Stores the chain's heads from `from` on, and what a rotation marks, as `post_bundle_head` does in a rotation head's transaction. */
async function store(person: Started, heads: readonly Uint8Array[], from: number): Promise<void> {
  for (let seq = from; seq < heads.length; seq += 1) {
    const opened = await core.verifyBundle(heads.slice(0, seq + 1), null);
    if (!opened.ok) {
      throw new Error(`the vectors' chain doesn't verify through its head ${seq}`);
    }
    await backend.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, $5)", [
      person.user.user,
      seq,
      opened.head,
      heads[seq],
      backend.clock.now,
    ]);
  }
}

function put(person: Started, card: Uint8Array): Promise<Answer> {
  const context = { user: { id: person.user.user, account: person.account }, body: { card }, now: backend.clock.now } as unknown as RouteContext;
  return putTalkCard({ pool: backend.pool, chains, deployment: "local" })(context);
}

/** Stores a card of number `n` under `rotations` as the newest, so that a real card's number can follow it. */
async function heldAt(person: Started, rotations: number, n: number): Promise<void> {
  await backend.pool.query("INSERT INTO api.talk_cards (user_id, rotations, n, card, stored) VALUES ($1, $2, $3, $4, $5)", [
    person.user.user,
    rotations,
    n,
    new Uint8Array([1]),
    backend.clock.now,
  ]);
}

/** Stores a real card, after the one its number follows when it isn't an identity's first. */
async function stored(person: Started, id: string): Promise<void> {
  const { rotations, n } = readOf(id);
  if (n > 1) {
    expect((await put(person, cardOf(id))).body).toEqual({ error: "card_refused", detail: "not_next" });
    await heldAt(person, rotations, n - 1);
  }
  expect((await put(person, cardOf(id))).body).toEqual({ rotations, n, at: backend.clock.now });
}

async function served(person: Started): Promise<unknown> {
  const answer = await backend.send({ method: "GET", target: `/v1/people/${encodeBase64url(person.account)}`, headers: [bearer(person.user.token)] });
  expect(answer.status).toBe(200);
  return answer.json?.talk;
}

describe("a talk card, checked by the real core", () => {
  it("stores a card the current identity signed, and serves the bytes the account's own devices take", async () => {
    const heads = headsOf("taken");
    const person = await started(heads);
    await stored(person, "taken");
    const talk = await served(person);
    expect(talk).toBe(encodeBase64url(cardOf("taken")));
    const opened = (await instance("local")).openChain({ heads, pinned: null });
    if (!opened.ok) {
      throw new Error(`the vectors' chain is refused: ${opened.code}`);
    }
    expect(opened.chain.verifyOwnTalkCard(new Uint8Array(Buffer.from(String(talk), "base64url")))).toMatchObject({ ok: true, ...readOf("taken") });
    // The held bytes again, and nothing of a real card changed: a byte more is no card.
    expect((await put(person, cardOf("taken"))).status).toBe(200);
    expect((await put(person, new Uint8Array([...cardOf("taken"), 0]))).status).toBe(400);
  });

  it("refuses with the core's code, before any number is looked at, every card of the vectors its chain doesn't take", async () => {
    const person = await started(headsOf("taken"));
    await heldAt(person, 0, 4_294_967_295);
    const chain = headsOf("taken").map((head) => encodeBase64url(head));
    const refusals = cases.filter(
      (each) =>
        each.operation === "verify_own_talk_card" &&
        "error" in each &&
        each.inputs.array("heads").every((head, seq) => head instanceof Uint8Array && encodeBase64url(head) === chain[seq]) &&
        each.inputs.array("heads").length === chain.length,
    );
    const codes = refusals.map((each) => ("error" in each ? each.error : ""));
    expect(new Set(codes)).toEqual(new Set(["wrong_account", "invalid_key", "bad_signature", "stale_card", "malformed"]));
    for (const [index, each] of refusals.entries()) {
      expect((await put(person, each.inputs.bytes("card"))).body, each.id).toEqual({ error: "card_refused", detail: codes[index] });
    }
  });

  it("takes the new identity's card after a rotation, and never again one the replaced identity signed", async () => {
    const heads = headsOf("rotated");
    const before = headsOf("taken").length;
    const person = await started(heads.slice(0, before));
    await stored(person, "taken");
    await store(person, heads, before);
    const client = await backend.pool.connect();
    try {
      await markRotated(client, person.user.user, backend.clock.now);
    } finally {
      client.release();
    }
    expect(await served(person)).toBeUndefined();
    for (const id of ["old-identity", "old-identity-ahead", "taken"]) {
      expect((await put(person, cardOf(id))).body, id).toEqual({ error: "card_refused", detail: "old_identity" });
    }
    expect((await put(person, cardOf("rotations-behind"))).body).toEqual({ error: "card_refused", detail: "stale_card" });
    await stored(person, "rotated");
    expect(await served(person)).toBe(encodeBase64url(cardOf("rotated")));
  });
});
