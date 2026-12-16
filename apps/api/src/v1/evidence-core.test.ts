// Rule 208 with the real crypto core: the items and the cards are the peers vectors' own (docs/specs/crypto-objects-peers/v1.vectors.json,
// the `check_peer_item` cases), since an item is signed with a `peers` secret and a card on a full device, and the backend holds neither.
// What the fake core can't show is here: a real signed item decoded and refused or taken for the two accounts it names, the core's own
// word on a real signature under each stored card, and the padded check running to the signature. The two accounts are the vectors'
// own, each stored by posting its genesis as its device would; the cards are put in the history as `put_card` stores them
// (person-record-core.test.ts has that route with the real core), since storing one over HTTP needs a device key the vectors don't hold.
import { readFileSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorCase, vectorFilePath } from "@sylo/vectors/vectors";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Core } from "../core.ts";
import { padCard } from "../core-wasm.ts";
import { bearer, devSignIn, json, type RawAnswer, type SignedIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore, serviceSigner } from "../test/core.ts";
import { type Signer, serviceRequest } from "../test/fake-requests.ts";
import { NO_ACCOUNT, READER } from "../test/people.ts";

const repoRoot = new URL("../../../../", import.meta.url);
const cases = parseVectorFile(readFileSync(new URL(vectorFilePath("crypto-objects-peers", 1), repoRoot), "utf8"), "crypto-objects-peers", 1).cases;

function vector(id: string): VectorCase {
  const found = cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`the peers vectors have no ${id}`);
  }
  return found;
}

const itemOf = (id: string): Uint8Array => vector(`check-peer-item-${id}`).inputs.bytes("item");
const cardOf = (id: string): Uint8Array => vector(`check-peer-item-${id}`).inputs.bytes("card");
function genesisOf(id: string): Uint8Array {
  const [genesis] = vector(id).inputs.array("heads");
  if (!(genesis instanceof Uint8Array)) {
    throw new Error(`${id} holds no genesis`);
  }
  return genesis;
}

// Ana signed the vectors' note for Ben under her epoch 2; Ben signed one for her under his.
const NOTE = itemOf("note");
const ANA_CARD_2 = cardOf("note");
const ANA_CARD_2_AGAIN = cardOf("card-again");
const ANA_CARD_2_OTHER_KEY = cardOf("card-other-spk");
const ANA_NOTE_1 = itemOf("earlier-card");
const ANA_CARD_1 = cardOf("earlier-card");
const FROM_BEN = itemOf("other-way");
const BEN_CARD_2 = cardOf("other-way");
const DAY_MS = 86_400_000;

let backend: TestBackend;
let core: Core;
let signReview: Signer;

beforeAll(async () => {
  core = await realCore();
  backend = await startBackend({ core, devNames: ["dev-a", "dev-b"], feedbackPerDay: 100 });
  // The review page's own key, signing as the page does (rule 180): the real core checks a real signature.
  signReview = await serviceSigner(backend.reviewKey.seed);
});
afterAll(() => backend.close());

beforeEach(async () => {
  await backend.pool.query("TRUNCATE api.users, api.bundle_heads, api.devices, api.sessions, api.email_codes CASCADE");
});

interface Held extends SignedIn {
  readonly account: Uint8Array;
}

/** Signs in naming a vectors' genesis identity, as the device that made it would, and posts the genesis: the account is then the vectors'. */
async function account(name: string, genesis: Uint8Array): Promise<Held> {
  const decoded = core.decodeBundleHead(genesis);
  if (!decoded.ok) {
    throw new Error("the vectors' genesis doesn't decode");
  }
  const user = await devSignIn(backend, name, { identity: decoded.identity });
  const answer = await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(genesis) }, [bearer(user.token)]));
  if (answer.status !== 200) {
    throw new Error(`the vectors' genesis answered ${answer.status} ${JSON.stringify(answer.json)}`);
  }
  const { rows } = await backend.pool.query("SELECT account FROM api.users WHERE id = $1", [user.user]);
  return { ...user, account: new Uint8Array(rows[0].account) };
}

const ana = () => account("dev-a", genesisOf("verify-own-line-whole"));
const ben = () => account("dev-b", genesisOf("verify-contact-pin-background"));

async function held(who: Held, card: Uint8Array, epoch: number, replaced?: { readonly at: number; readonly by: string }): Promise<void> {
  await backend.pool.query(
    "INSERT INTO api.peer_cards (user_id, epoch, card, identity, rotations, stored, replaced, by) VALUES ($1, $2, $3, $4, 0, $5, $6, $7)",
    [who.user, epoch, Buffer.from(card), Buffer.alloc(32, 7), START - 30 * DAY_MS, replaced?.at ?? null, replaced?.by ?? null],
  );
}

function send(reporter: Held, about: Held | Uint8Array, items: readonly Uint8Array[]): Promise<RawAnswer> {
  const reported = about instanceof Uint8Array ? about : about.account;
  const body = {
    kind: "person",
    target: "person",
    reason: "harassment",
    account: encodeBase64url(reported),
    evidence: items.map((item) => encodeBase64url(item)),
    okay: true,
  };
  return backend.send(json("POST", "/v1/feedback", body, [bearer(reporter.token)]));
}

async function marks(answer: RawAnswer): Promise<readonly unknown[]> {
  expect([answer.status, answer.json?.evidence]).toEqual([200, "kept"]);
  const target = `/v1/ops/reports/${String(answer.json?.id)}/evidence?reviewer=${READER}`;
  const shown = await backend.send(serviceRequest(backend, { method: "GET", target, account: NO_ACCOUNT, key: "review" }, signReview));
  expect(shown.status).toBe(200);
  const entries = (shown.json?.entries ?? []) as { items: { item: string; check: string; mine: boolean; replaced?: number }[] }[];
  return (entries.at(-1)?.items ?? []).map(({ check, mine, replaced }) => (replaced === undefined ? [check, mine] : [check, mine, replaced]));
}

describe("real signed items against the cards the backend stored", () => {
  it("the vectors' accounts are the ones their items name", async () => {
    const [a, b] = [await ana(), await ben()];
    const note = core.decodePeerItem(NOTE);
    expect(note).toMatchObject({ ok: true, from: a.account, to: b.account, epoch: 2 });
    expect(core.decodePeerItem(FROM_BEN)).toMatchObject({ ok: true, from: b.account, to: a.account });
    expect(core.checkPeerItem(NOTE, ANA_CARD_2)).toMatchObject({ ok: true, from: a.account, to: b.account, epoch: 2 });
  });

  it("reads a card's peer signing key by decoding it alone: the same for a card published again, another for a card of another key", () => {
    const key = core.peerCardKey(ANA_CARD_2);
    if (!key.ok) {
      throw new Error("the vectors' card doesn't decode");
    }
    expect(key.spk).toHaveLength(32);
    expect(core.peerCardKey(ANA_CARD_2_AGAIN)).toEqual({ ok: true, spk: key.spk });
    const other = core.peerCardKey(ANA_CARD_2_OTHER_KEY);
    expect(other.ok && Buffer.from(other.spk).equals(Buffer.from(key.spk))).toBe(false);
    expect(other.ok).toBe(true);
    // An item is no card, and nothing that isn't one has a key to read.
    expect(core.peerCardKey(NOTE).ok).toBe(false);
  });

  it("marks an item current under the newest card, earlier under a replaced one, and unchecked once a byte of it changed", async () => {
    const [a, b] = [await ana(), await ben()];
    const turned = START - 3 * DAY_MS;
    await held(a, ANA_CARD_1, 1, { at: turned, by: "card" });
    await held(a, ANA_CARD_2, 2);
    await held(b, BEN_CARD_2, 2);
    const items = [NOTE, ANA_NOTE_1, FROM_BEN, itemOf("tampered-body"), itemOf("tampered-signature"), itemOf("tampered-kind"), itemOf("signed-by-identity")];
    expect(await marks(await send(b, a, items))).toEqual([
      ["current", false],
      ["earlier", false, turned],
      // Ben's own item, checked under Ben's own card: his keys signed it, which says nothing of Ana.
      ["current", true],
      ["unchecked", false],
      ["unchecked", false],
      ["unchecked", false],
      ["unchecked", false],
    ]);
    // The other way round: Ana reports Ben with the same items, and what was hers is now `mine`.
    expect(await marks(await send(a, b, [NOTE, FROM_BEN]))).toEqual([
      ["current", true],
      ["current", false],
    ]);
  });

  it("checks an item against every card of its epoch: the one stored last that verifies, past one that names another key", async () => {
    const [a, b] = [await ana(), await ben()];
    const restarted = START - DAY_MS;
    // The line started over: the epoch's card published again with the same keys. The item verifies under both, and the newest is used.
    await held(a, ANA_CARD_2, 2, { at: restarted, by: "line" });
    await held(a, ANA_CARD_2_AGAIN, 2);
    expect(await marks(await send(b, a, [NOTE]))).toEqual([["current", false]]);
    // A newer card of the epoch that names another signing key bears the item out no more: the earlier card does, as replaced.
    await backend.pool.query("DELETE FROM api.peer_cards WHERE user_id = $1", [a.user]);
    await held(a, ANA_CARD_2, 2, { at: restarted, by: "line" });
    await held(a, ANA_CARD_2_OTHER_KEY, 2);
    expect(await marks(await send(b, a, [NOTE]))).toEqual([["restarted", false, restarted]]);
    // That other key's card alone, a card of another epoch alone, and no card: nothing to check under.
    await backend.pool.query("DELETE FROM api.peer_cards WHERE user_id = $1 AND replaced IS NOT NULL", [a.user]);
    expect(await marks(await send(b, a, [NOTE, ANA_NOTE_1]))).toEqual([
      ["unchecked", false],
      ["unchecked", false],
    ]);
    await backend.pool.query("DELETE FROM api.peer_cards WHERE user_id = $1", [a.user]);
    expect(await marks(await send(b, a, [NOTE]))).toEqual([["unchecked", false]]);
  });

  it("marks a rotated card's item rotated, with when", async () => {
    const [a, b] = [await ana(), await ben()];
    const rotated = START - 2 * DAY_MS;
    await held(a, ANA_CARD_2, 2, { at: rotated, by: "rotation" });
    expect(await marks(await send(b, a, [NOTE]))).toEqual([["rotated", false, rotated]]);
  });

  it("refuses what is no signed item, an envelope and a card among them, and an item that names a third account", async () => {
    const [a, b] = [await ana(), await ben()];
    await held(a, ANA_CARD_2, 2);
    const refused = [400, { error: "evidence_invalid" }];
    const not: Record<string, Uint8Array> = {
      malformed: itemOf("item-malformed"),
      "the sealed envelope": itemOf("item-sealed"),
      "a card": itemOf("item-is-card"),
      "an item to itself": itemOf("item-to-self"),
      // Signed by Ana for Ben, then its `to` changed: it names a third account, whatever its signature would say.
      "an item to a third account": itemOf("tampered-to"),
    };
    for (const [name, item] of Object.entries(not)) {
      const answer = await send(b, a, [NOTE, item]);
      expect([answer.status, answer.json], name).toEqual(refused);
    }
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.person_report_evidence WHERE user_id = $1", [b.user])).rows[0].n).toBe(0);
  });

  it("pads a check that has no card to try with one that runs to the item's signature and fails there", async () => {
    const crypto = await instance("local");
    const names = core.decodePeerItem(NOTE);
    if (!names.ok) {
      throw new Error("the vectors' note doesn't decode");
    }
    // The made-up card decodes, is the item's `from`'s and of its epoch, and no signature is valid under its key.
    expect(crypto.checkPeerItem({ item: NOTE, card: padCard(crypto, names) })).toEqual({ ok: false, code: "bad_signature" });
    expect(() => core.padPeerItemCheck(NOTE, names)).not.toThrow();
    crypto.dropAll();
  });
});
