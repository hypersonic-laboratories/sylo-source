// A root key rotation at the per-person object (rules 80 to 82), end to end in workerd: a pinned rotation and its new identity, a head of the
// replaced identity, a plain fork replaced and a trusted one kept, the rotation record across a pin reset, a reset's cancel by each kind of
// key, and a deposit a rotation spent. The chains are the rotation vectors' own, since a rotation head is made only on the device it keeps;
// the backend stand-in serves whichever of them a test says. The Worker runs no loop mode: lab and the default mode are the same here.
import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorCase, VectorFields } from "@sylo/vectors/vectors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import rotate from "../../../docs/specs/crypto-objects-rotate/v1.vectors.json?raw";
import talk from "../../../docs/specs/crypto-objects-talk/v1.vectors.json?raw";
import { addressOf } from "./address.ts";
import { LOOK_COOLDOWN_MS, UNVERIFIED_COOLDOWN_MS } from "./person.ts";
import { leftForRotation, redeemCheck } from "./rules.ts";
import { ok, TEST_BACKEND_URL, TestBackend, TestPerson, workerKeys } from "./test-backend.ts";

const crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const cases = parseVectorFile(rotate, "crypto-objects-rotate", 1).cases;

function vector(id: string): VectorCase {
  const found = cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`the rotation vectors have no ${id}`);
  }
  return found;
}

function heads(id: string, name = "heads"): Uint8Array[] {
  return vector(id)
    .inputs.array(name)
    .map((head) => {
      if (!(head instanceof Uint8Array)) {
        throw new Error(`${id}: a head that isn't bytes`);
      }
      return head;
    });
}

const b64 = encodeBase64url;
const GENESIS = heads("replace-fork-plain-sibling")[0] ?? new Uint8Array();
const ROTATION = heads("replace-fork-plain-sibling")[1] ?? new Uint8Array();
const PLAIN = heads("replace-fork-plain-sibling", "kept")[1] ?? new Uint8Array();
const TRUSTED = heads("replace-fork-trusted-branch", "kept")[1] ?? new Uint8Array();
const ACCOUNT = ok(crypto.openChain({ heads: [GENESIS], pinned: null })).account;
const AT = b64(ACCOUNT);

/** The vectors' account at the backend stand-in: whichever chain a test has it serve. */
const served = { accountText: AT, heads: [] as Uint8Array[] };
let backend: TestBackend;

interface Sent {
  readonly status: number;
  readonly json: Record<string, unknown>;
}

async function call(method: string, target: string, body?: unknown): Promise<Sent> {
  const response = await SELF.fetch(`https://keyrelease.internal${target}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

const sendHead = (head: Uint8Array) => call("POST", `/v1/cancel/${AT}`, { head: b64(head) });
const state = async () => (await call("GET", `/v1/state/${AT}`)).json;
const pinned = async () => (await call("GET", `/v1/heads/${AT}`)).json.heads;
const idOf = (head: Uint8Array) => b64(ok(crypto.decodeObject("bundle", head)).id);
const fetches = () => backend.answered.filter((each) => each.target.startsWith("/v1/bundle")).length;

/** A redemption that gets as far as the chain: the object fetches the backend's chain, and the garbage intent is refused after it. */
function fetchChain(): Promise<Sent> {
  const activation = crypto.createActivation();
  return call("POST", `/v1/redeem/${AT}`, { intent: b64(new Uint8Array(40).fill(1)), activation: b64(activation.keyObject) });
}

beforeEach(async () => {
  served.heads = [];
  backend = new TestBackend(served as unknown as TestPerson);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  // Every test shares the vectors' one account, and so one object: each starts from an object with nothing kept.
  expect((await call("POST", `/v1/purge/${AT}`)).status).toBe(200);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Moves the clock the object reads by `ms`: past the cooldown between two fetches that heads on `cancel` ask for. */
function later(ms: number): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ms);
}

/** The same head with its last byte changed: it still decodes, and its signature no longer verifies. */
function unsigned(head: Uint8Array): Uint8Array {
  const changed = head.slice();
  changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
  return changed;
}

describe("a rotation at the per-person object (rule 80)", () => {
  it("pins a rotation head like any other, answers the new identity, the trusted set and the record, and refuses the old identity", async () => {
    const old = heads("chain-rotate-then-old-identity");
    const next = heads("chain-rotate-then-new-identity");
    expect((await state()).rotations).toBeUndefined();
    expect((await sendHead(GENESIS)).json).toMatchObject({ head: "taken" });
    const before = await state();
    expect(before).toMatchObject({ rotations: 0, identity: b64(ok(crypto.openChain({ heads: [GENESIS], pinned: null })).chain.last().identity) });
    expect((await sendHead(ROTATION)).json).toEqual({ pin: { seq: 1, id: idOf(ROTATION) }, head: "taken" });

    const rotated = ok(crypto.openChain({ heads: [GENESIS, ROTATION], pinned: null })).chain;
    const after = await state();
    expect(after).toMatchObject({ rotations: 1, identity: b64(rotated.state().identity), pin: { seq: 1 } });
    expect(after.identity).not.toBe(before.identity);
    // The trusted set by public key: each is a key whose id the core's set holds, in its order.
    const trusted = after.trusted as { readonly recovery?: string; readonly keys: readonly string[] };
    const kids = trusted.keys.map((pk) => b64(crypto.keyId("es256", decodeBase64url(pk) ?? new Uint8Array())));
    expect(kids).toEqual(rotated.state().trusted.map(b64));
    expect(kids.length).toBeGreaterThan(0);
    expect(trusted.recovery).toBe(rotated.state().recovery === null ? undefined : b64(rotated.state().recovery ?? new Uint8Array()));

    expect((await sendHead(old[2] ?? new Uint8Array())).json).toMatchObject({ head: "old_identity", pin: { seq: 1 } });
    expect((await sendHead(next[2] ?? new Uint8Array())).json).toMatchObject({ head: "taken", pin: { seq: 2 } });
    // It fetched nothing: each head followed on from its pin.
    expect(fetches()).toBe(0);
  });

  it("answers a chain refused for a replaced identity as chain_refused with the code, on redeem", async () => {
    served.heads = heads("chain-rotate-then-old-identity");
    expect((await fetchChain()).json).toEqual({ error: "chain_refused", detail: "old_identity" });
  });

  it("replaces a plain fork with the backend's branch that ends in a rotation, when the rotation head arrives on the route", async () => {
    await sendHead(GENESIS);
    expect((await sendHead(PLAIN)).json).toMatchObject({ head: "taken", pin: { seq: 1, id: idOf(PLAIN) } });
    // The backend doesn't hold the rotation yet: the head follows on from no pin, and the backend's chain doesn't carry it.
    served.heads = [GENESIS];
    expect((await sendHead(ROTATION)).json).toMatchObject({ head: "stale_bundle", pin: { seq: 1, id: idOf(PLAIN) } });
    later(LOOK_COOLDOWN_MS);
    served.heads = [GENESIS, ROTATION];
    expect((await sendHead(ROTATION)).json).toEqual({ pin: { seq: 1, id: idOf(ROTATION) }, head: "taken" });
    expect(await pinned()).toEqual([b64(GENESIS), b64(ROTATION)]);
    expect(await state()).toMatchObject({ rotations: 1, head: b64(ROTATION) });
    // The plain head it kept is gone for good, and is a fork now.
    expect((await sendHead(PLAIN)).json).toMatchObject({ head: "bundle_fork" });
  });

  it("replaces a longer plain branch at a redemption, which fetches the backend's chain", async () => {
    const branch = heads("replace-fork-plain-branch", "kept");
    for (const head of branch) {
      expect((await sendHead(head)).json).toMatchObject({ head: "taken" });
    }
    served.heads = heads("replace-fork-plain-branch");
    expect((await fetchChain()).json).toMatchObject({ error: "intent_refused" });
    expect(await pinned()).toEqual(served.heads.map(b64));
    expect(await state()).toMatchObject({ rotations: 1, pin: { seq: 1 } });
  });

  it("keeps a branch that holds a trusted head: the backend's rotation is a fork, on the route and at a redemption", async () => {
    await sendHead(GENESIS);
    expect((await sendHead(TRUSTED)).json).toMatchObject({ head: "taken" });
    served.heads = [GENESIS, ROTATION];
    expect((await sendHead(ROTATION)).json).toEqual({ pin: { seq: 1, id: idOf(TRUSTED) }, head: "bundle_fork" });
    expect((await fetchChain()).json).toEqual({ error: "chain_refused", detail: "bundle_fork" });
    expect(await pinned()).toEqual([b64(GENESIS), b64(TRUSTED)]);
    expect(await state()).toMatchObject({ rotations: 0 });
  });

  it("fetches nothing for a fork that is no rotation head, and refuses a backend's fork that holds none", async () => {
    await sendHead(GENESIS);
    await sendHead(PLAIN);
    const other = heads("replace-fork-no-rotation");
    served.heads = other;
    expect((await sendHead(other[1] ?? new Uint8Array())).json).toMatchObject({ head: "bundle_fork" });
    expect(fetches()).toBe(0);
    expect((await fetchChain()).json).toEqual({ error: "chain_refused", detail: "bundle_fork" });
    expect(await pinned()).toEqual([b64(GENESIS), b64(PLAIN)]);
  });

  it("answers unavailable when the backend can't be had for a rotation head that follows on from no pin", async () => {
    await sendHead(GENESIS);
    await sendHead(PLAIN);
    backend.setDown(true);
    expect((await sendHead(ROTATION)).status).toBe(503);
    backend.setDown(false);
    expect(await pinned()).toEqual([b64(GENESIS), b64(PLAIN)]);
  });
});

describe("a head on cancel that asks for the backend's chain (rule 80; backend API rule 202)", () => {
  it("is refused with no fetch unless it verifies on the heads the object keeps", async () => {
    await sendHead(GENESIS);
    await sendHead(PLAIN);
    served.heads = [GENESIS, ROTATION];
    // Shaped like a rotation head and following the genesis, with a signature that doesn't verify.
    expect((await sendHead(unsigned(ROTATION))).json).toMatchObject({ head: "bundle_fork" });
    // Signed by the identity key with no authority, as whoever holds the old root key can sign one.
    expect((await sendHead(heads("chain-rotate-no-authority").at(-1) ?? new Uint8Array())).json).toMatchObject({ head: "bundle_fork" });
    // A rotation head whose `prev` the object doesn't keep can't be verified here.
    expect((await sendHead(heads("chain-rotate-then-new-identity")[2] ?? new Uint8Array())).json).toMatchObject({ head: "chain_broken" });
    expect(fetches()).toBe(0);
    expect(await pinned()).toEqual([b64(GENESIS), b64(PLAIN)]);
  });

  it("checks no second rotation-shaped head for a few seconds after one fails, and starts the fetch's cooldown only once the backend answered", async () => {
    await sendHead(GENESIS);
    await sendHead(PLAIN);
    later(0);
    served.heads = [GENESIS, ROTATION];
    expect((await sendHead(unsigned(ROTATION))).json).toMatchObject({ head: "bundle_fork" });
    // The genuine head inside that time is refused once, unread.
    later(UNVERIFIED_COOLDOWN_MS - 1);
    expect((await sendHead(ROTATION)).json).toMatchObject({ head: "bundle_fork" });
    expect(fetches()).toBe(0);
    later(1);
    // A backend that can't be had starts no cooldown: the head is taken as soon as it can be.
    backend.setDown(true);
    expect((await sendHead(ROTATION)).status).toBe(503);
    backend.setDown(false);
    expect((await sendHead(ROTATION)).json).toMatchObject({ head: "taken", pin: { seq: 1, id: idOf(ROTATION) } });
  });

  it("is fetched for once when it verifies, and not again within the cooldown", async () => {
    await sendHead(GENESIS);
    await sendHead(PLAIN);
    // The clock stands still from here but where the test moves it.
    later(0);
    // The backend still serves the plain branch: the fetch changes nothing, and is the one fetch of this cooldown.
    served.heads = [GENESIS, PLAIN];
    expect((await sendHead(ROTATION)).json).toMatchObject({ head: "bundle_fork" });
    expect(fetches()).toBe(1);
    served.heads = [GENESIS, ROTATION];
    expect((await sendHead(ROTATION)).json).toMatchObject({ head: "bundle_fork" });
    later(LOOK_COOLDOWN_MS - 1);
    expect((await sendHead(ROTATION)).json).toMatchObject({ head: "bundle_fork" });
    expect(fetches()).toBe(1);
    later(1);
    expect((await sendHead(ROTATION)).json).toMatchObject({ head: "taken", pin: { seq: 1, id: idOf(ROTATION) } });
    expect(fetches()).toBe(2);
  });
});

describe("the rotation record, and a reset's cancel (rule 82)", () => {
  /** What a pin reset does to the object's storage: it clears the heads and leaves the rest, the rotation record among it. */
  async function resetPin(): Promise<void> {
    const stub = env.PERSON.get(env.PERSON.idFromName(addressOf(ACCOUNT)));
    await runInDurableObject(stub, (_instance, durable) => {
      durable.storage.sql.exec("DELETE FROM heads");
    });
    // The object starts again from its storage, as it does after any restart: the chain it held in memory goes with it.
    await runInDurableObject(stub, (_instance, durable) => {
      durable.abort("a pin reset");
    }).catch(() => undefined);
  }

  it("keeps the record across a pin reset, refuses a chain with fewer rotations, and takes a sibling rotation the backend holds", async () => {
    await sendHead(GENESIS);
    await sendHead(ROTATION);
    await resetPin();
    expect(await state()).toEqual({ since: expect.any(Number), rotations: 1 });

    // A backend that serves an older prefix, or a branch with no rotation, can't roll the object back: at a redemption or on the route.
    served.heads = heads("replace-fork-reset-fewer");
    expect((await fetchChain()).json).toEqual({ error: "chain_refused", detail: "stale_bundle" });
    expect((await sendHead(GENESIS)).json).toEqual({ head: "stale_bundle" });
    served.heads = [GENESIS];
    expect((await sendHead(GENESIS)).json).toEqual({ head: "stale_bundle" });
    expect(await pinned()).toEqual([]);

    // A chain with as many rotations is taken, a sibling of the rotation it pinned before among them.
    const sibling = heads("replace-fork-reset-sibling-rotation");
    served.heads = sibling;
    // After a reset only the account's own genesis asks for a fetch, and not within the cooldown of the fetch before.
    const asked = fetches();
    expect((await sendHead(sibling[1] ?? new Uint8Array())).json).toEqual({ head: "stale_bundle" });
    expect((await sendHead(unsigned(GENESIS))).json).toEqual({ head: "stale_bundle" });
    expect((await sendHead(GENESIS)).json).toEqual({ head: "stale_bundle" });
    expect(fetches()).toBe(asked);
    later(LOOK_COOLDOWN_MS);
    expect((await sendHead(GENESIS)).json).toMatchObject({ head: "taken", pin: { seq: 1, id: idOf(sibling[1] ?? new Uint8Array()) } });
    expect(await state()).toMatchObject({ rotations: 1 });
    expect(await pinned()).toEqual(sibling.map(b64));
  });

  it("loses the record with everything else when its storage is lost", async () => {
    await sendHead(GENESIS);
    await sendHead(ROTATION);
    expect((await call("POST", `/v1/purge/${AT}`)).status).toBe(200);
    expect((await state()).rotations).toBeUndefined();
    expect((await sendHead(GENESIS)).json).toMatchObject({ head: "taken" });
  });

  // The cases of the vectors' main account, which is this object's: a chain of another account is not its to take.
  const cancels = cases.filter(
    (each) =>
      each.operation === "verify_cancel" &&
      each.id.startsWith("verify-cancel-reset-") &&
      b64(ok(crypto.decodeObject("bundle", heads(each.id)[0] ?? new Uint8Array())).id) === AT,
  );
  it.for(cancels)("takes a reset's cancel only from a trusted signer where the chain has one: $id", async (each) => {
    for (const head of heads(each.id)) {
      expect((await sendHead(head)).json).toMatchObject({ head: "taken" });
    }
    const cancel = each.inputs.bytes("cancel");
    const answer = await call("POST", `/v1/cancel/${AT}`, { cancel: b64(cancel) });
    expect(answer.json.cancel).toBe("error" in each ? each.error : "recorded");
  });

  it("covers a trusted key that signs and each kind of key that may not", () => {
    const outcomes = new Set(cancels.map((each) => ("error" in each ? each.error : each.expected.text("role"))));
    expect(cancels.map((each) => each.id)).toEqual(
      expect.arrayContaining(["verify-cancel-reset-trusted-listed", "verify-cancel-reset-passcode-trusted-chain"]),
    );
    expect([...outcomes]).toEqual(expect.arrayContaining(["biometric", "wrong_key_role", "bad_signature"]));
  });
});

describe("epochs older than a rotation's (rule 81)", () => {
  /**
   * A redemption of the rotation vectors: the chain's rotation epochs from the core, the epochs the vector's intent names, and the epochs
   * the core's redemption gives, as the vector says (its deposit is sealed for the vectors' own Worker, which the core's own runner redeems).
   */
  function redeemed(id: string) {
    const found = vector(id);
    const chain = ok(crypto.openChain({ heads: heads(id), pinned: null })).chain;
    const named = ok(crypto.decodeObject("intent", found.inputs.bytes("intent"))).object.scopes as { scope: string; epoch: number }[];
    const given = "expected" in found ? found.expected.array("scopes") : [];
    const releasable = given.map((each) => {
      if (!(each instanceof VectorFields)) {
        throw new Error("a scope epoch that isn't an object");
      }
      return { scope: each.text("scope"), epoch: each.integer("epoch") };
    });
    return { rotated: leftForRotation(chain.state().floors, named, releasable), left: releasable.length };
  }

  const decide = (facts: { readonly left: number; readonly rotated: boolean }) =>
    redeemCheck({
      activation: () => "ok",
      chain: () => Promise.resolve("ok"),
      intent: () => Promise.resolve("ok"),
      kind: () => "task",
      occurrence: null,
      due: () => "ok",
      proofSent: false,
      proof: () => "ok",
      active: () => true,
      kept: () => false,
      known: () => false,
      served: () => 0,
      releases: () => 4,
      made: () => 0,
      deposit: () => Promise.resolve("ok"),
      left: () => facts.left,
      rotated: () => facts.rotated,
      covered: () => false,
    });

  it("answers rotated_epoch for a deposit that holds only epochs older than the rotation's, and releases what is left of one that holds more", async () => {
    const onlyOld = redeemed("redeem-rotated-only-old");
    expect(onlyOld).toEqual({ rotated: true, left: 0 });
    expect(await decide(onlyOld)).toEqual({ ok: false, code: "rotated_epoch" });
    const both = redeemed("redeem-rotated-both");
    expect(both.rotated).toBe(true);
    expect(both.left).toBeGreaterThan(0);
    expect(await decide(both)).toEqual({ ok: true, outcome: "release" });
    // A deposit whose every epoch was dropped, none of them for a rotation, stays nothing_released.
    expect(await decide({ left: 0, rotated: false })).toEqual({ ok: false, code: "nothing_released" });
    expect(leftForRotation([{ scope: "core", epoch: 3 }], [{ scope: "core", epoch: 3 }], [])).toBe(false);
    expect(leftForRotation([], [{ scope: "core", epoch: 1 }], [])).toBe(false);
  });

  it("reads a rotation that turned talk-box beside the scopes: what a deposit named of core is still told apart (crypto objects rule 371)", () => {
    const found = parseVectorFile(talk, "crypto-objects-talk", 1).cases.find((each) => each.id === "talk-chain-state-rotated");
    const chain = (found?.inputs.array("heads") ?? []).flatMap((head) => (head instanceof Uint8Array ? [head] : []));
    const { floors } = ok(crypto.openChain({ heads: chain, pinned: null })).chain.state();
    expect(floors.map(({ scope, epoch }) => `${scope}/${epoch}`)).toEqual(["core/3", "peers/3", "talk-box/3", "vault/3"]);
    // No deposit names `talk-box`, since no intent may: its floor says nothing of one that names `core`.
    expect(leftForRotation(floors, [{ scope: "core", epoch: 2 }], [])).toBe(true);
    expect(leftForRotation(floors, [{ scope: "core", epoch: 3 }], [])).toBe(false);
    expect(leftForRotation(floors, [{ scope: "files", epoch: 1 }], [])).toBe(false);
  });

  it("treats a deposit answered rotated_epoch as spent: nothing is released under it again, whatever chain it is shown", async () => {
    // A person's own routine, due now, whose deposit the object has marked spent, as it does when it answers `rotated_epoch`.
    const person = new TestPerson();
    const own = new TestBackend(person);
    vi.restoreAllMocks();
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? own.handle(request) : real(input, init);
    });
    const occurrence = Math.ceil((Date.now() + 60_000) / 60_000) * 60_000;
    const routine = person.routine(Math.floor((occurrence % 86_400_000) / 60_000));
    const deposit = person.deposit(routine.intent, workerKeys(crypto).recipientPk);
    own.putDeposit(person, routine.intent, deposit);
    const activation = crypto.createActivation();
    const stamped = await call("POST", `/v1/stamp/${person.accountText}`, { intent: b64(person.session(activation.id)) });
    expect(stamped.status).toBe(200);
    const stub = env.PERSON.get(env.PERSON.idFromName(addressOf(person.account)));
    const id = ok(crypto.decodeObject("envelope", deposit)).id;
    await runInDurableObject(stub, (_instance, durable) => {
      durable.storage.sql.exec("INSERT INTO spent (deposit) VALUES (?)", id);
    });
    const body = { intent: b64(routine.intent), activation: b64(activation.keyObject), occurrence };
    const refused = await call("POST", `/v1/redeem/${person.accountText}`, body);
    expect(refused).toEqual({ status: 409, json: { error: "rotated_epoch" } });
    expect(own.releasesLogged(person)).toEqual([]);
    // A new deposit, as a renewal brings, is released as any other.
    await runInDurableObject(stub, (_instance, durable) => {
      durable.storage.sql.exec("DELETE FROM spent");
    });
    expect((await call("POST", `/v1/redeem/${person.accountText}`, body)).status).toBe(200);
  });
});
