// What holding users' chains costs the real core, and who waits for it: an open of a long chain lets other requests run between its heads; a
// proof that can't be one opens no chain; the cache weighs chains by their heads' bytes and keeps within its budget, so the core's memory
// stays far from its limit; and the core gives memory back only past its threshold, at an idle moment, at most once in a while.
import type { DevDevice, SyloCrypto } from "@sylo/crypto";
import { BundleChain, SyloCrypto as Crypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Core } from "../core.ts";
import { wasmCore } from "../core-wasm.ts";
import { bearer, devSignIn, json, type RawRequest, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { instance, realCore } from "../test/core.ts";
import { sha256Of } from "../test/fake-requests.ts";
import { ChainCache, chainWeight } from "./chains.ts";

let backend: TestBackend;
let maker: SyloCrypto;

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), devNames: Array.from({ length: 12 }, (_, index) => `dev-${index}`) });
  maker = await instance("local", { maxCallBytes: 8_388_608 });
});
afterAll(() => backend.close());

function ok<T extends { readonly ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) {
    throw new Error(`refused: ${JSON.stringify(result)}`);
  }
  return result as Extract<T, { ok: true }>;
}

interface Built {
  readonly device: DevDevice;
  readonly account: Uint8Array;
  readonly heads: readonly Uint8Array[];
  readonly ids: readonly Uint8Array[];
}

/** A chain of `count` heads after the genesis, each listing `scopes(seq)` as its epochs, made and checked with the test's own instance. */
function chainOf(count: number, scopes: (seq: number) => unknown[]): Built {
  const device = maker.createDevDevice();
  const now = Date.UTC(2026, 9, 8);
  const genesis = ok(device.genesis({ at: now, epochs: [{ scope: "core", epoch: 1, from: now }] })).head;
  const opened = ok(maker.openChain({ heads: [genesis], pinned: null }));
  const heads = [genesis];
  const ids = [opened.head];
  for (let seq = 1; seq <= count; seq++) {
    const members = { seq, account: opened.account, prev: ids.at(-1), at: now, devices: [device.deviceEntry()], scopes: scopes(seq) };
    const head = ok(device.signHead(members as never)).head;
    ids.push(ok(opened.chain.extend(head)).head);
    heads.push(head);
  }
  opened.chain.drop();
  return { device, account: opened.account, heads, ids };
}

/** The most scopes a chain may list over its life, with the genesis's one (the core's bound, rule 65), listed again by every head. */
const boundScopes = () =>
  Array.from({ length: 255 }, (_, index) => ({ scope: `x:${String(index).padStart(3, "0")}`, epoch: 1, kem: 65535, pk: new Uint8Array(1), from: 1 }));

/** A user signed in naming the chain's identity, whose stored chain it is, written as another replica would have: this one holds none of it. */
async function storedFor(name: string, built: Built): Promise<SignedIn> {
  const user = await devSignIn(backend, name, { identity: built.device.info().identity });
  await backend.pool.query("UPDATE api.users SET account = $2 WHERE id = $1", [user.user, built.account]);
  for (const [seq, head] of built.heads.entries()) {
    await backend.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, 0)", [
      user.user,
      seq,
      built.ids[seq],
      head,
    ]);
  }
  return user;
}

/** A device registration whose proof is well formed and fresh, but signed by a device the chain doesn't list: refused only once the chain is open. */
function strangersRegistration(user: SignedIn, built: Built, proofOf: (request: Uint8Array) => Uint8Array): RawRequest {
  const target = `/v1/devices/${encodeBase64url(built.device.info().id)}`;
  const body = JSON.stringify({ platform: "terminal" });
  const request = maker.requestDigest({ method: "PUT", target, bodyDigest: sha256Of(new TextEncoder().encode(body)) });
  return json("PUT", target, { platform: "terminal" }, [bearer(user.token), ["sylo-proof", encodeBase64url(proofOf(request))]]);
}

describe("opening a long chain", () => {
  it("lets another user's request run between its heads, rather than after the whole chain", async () => {
    const built = chainOf(800, boundScopes);
    const attacker = await storedFor("dev-0", built);
    const victim = await devSignIn(backend, "dev-1");
    const stranger = maker.createDevDevice();
    const account = built.account;
    const readDevices = () => backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(victim.token)] });
    const registration = strangersRegistration(
      attacker,
      built,
      (request) => ok(stranger.sign("request-proof", { account, bundle: account, request, at: backend.clock.now }, "background")).signed,
    );
    // The other user asks the moment the open begins: the request goes out once this turn of the event loop ends, which an open that took no
    // turns between its heads would hold back for the whole chain.
    // Progress is counted in heads, not milliseconds: how many heads the open had taken when the other user's read was answered cannot be moved by a loaded runner.
    const original = Crypto.prototype.openChain;
    const extended = vi.spyOn(BundleChain.prototype, "extend");
    let read: Promise<{ readonly status: number; readonly headsTaken: number }> | undefined;
    const opens = vi.spyOn(Crypto.prototype, "openChain").mockImplementation(function (this: Crypto, input) {
      if (read === undefined) {
        read = Promise.resolve()
          .then(readDevices)
          .then((answered) => ({ status: answered.status, headsTaken: extended.mock.calls.length }));
      }
      return original.call(this, input);
    });
    const answer = await backend.send(registration);
    opens.mockRestore();
    const victimRead = await read;
    const headsInAll = extended.mock.calls.length;
    extended.mockRestore();
    expect(answer.json).toEqual({ error: "proof_refused", detail: "unknown_key" });
    expect(victimRead?.status).toBe(200);
    // The open was the whole chain, and the other user was answered with most of it still to go: an open that took no turns between its heads would have
    // taken every one before the read could be answered.
    expect(headsInAll).toBe(800);
    expect(victimRead?.headsTaken).toBeLessThan(headsInAll / 2);
  }, 120_000);

  it("isn't begun for a proof that can't be one, nor for one too old or seen before", async () => {
    const built = chainOf(2, () => []);
    const user = await storedFor("dev-2", built);
    const opens = vi.spyOn(Crypto.prototype, "openChain");
    const proofs = vi.spyOn(BundleChain.prototype, "verifyRequestProof");
    const garbage = strangersRegistration(user, built, () => new Uint8Array(64).fill(1));
    expect((await backend.send(garbage)).json).toMatchObject({ error: "proof_refused" });
    const account = built.account;
    const stale = strangersRegistration(
      user,
      built,
      (request) => ok(built.device.sign("request-proof", { account, bundle: account, request, at: backend.clock.now - 60_001 }, "background")).signed,
    );
    expect((await backend.send(stale)).json).toEqual({ error: "stale_request" });
    expect(opens).not.toHaveBeenCalled();
    const fresh = strangersRegistration(
      user,
      built,
      (request) => ok(built.device.sign("request-proof", { account, bundle: account, request, at: backend.clock.now }, "background")).signed,
    );
    expect((await backend.send(fresh)).status).toBe(200);
    expect([opens.mock.calls.length, proofs.mock.calls.length]).toEqual([1, 1]);
    // Seen before: refused before the held chain is asked again.
    expect((await backend.send(fresh)).json).toEqual({ error: "replayed_request" });
    expect([opens.mock.calls.length, proofs.mock.calls.length]).toEqual([1, 1]);
    opens.mockRestore();
    proofs.mockRestore();
  }, 60_000);
});

describe("the core's memory", () => {
  it("is given back past the threshold, at most once a while, and never while a chain is opening", async () => {
    const built = chainOf(40, boundScopes);
    const core = wasmCore(await instance("local"), { renewAbove: 0, renewEveryMs: 60_000 });
    const held = ok(await core.openChain(built.heads.slice(0, 1), null)).chain;
    expect(core.relieve(1_000_000)).toBe(true);
    expect(held.alive).toBe(false);
    expect(core.relieve(1_000_001)).toBe(false);
    const opening = core.openChain(built.heads, null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(core.relieve(1_060_001)).toBe(false);
    expect(ok(await opening).chain.alive).toBe(true);
    expect(core.relieve(1_060_002)).toBe(true);
    const quiet = wasmCore(await instance("local"), { renewAbove: 2 ** 40, renewEveryMs: 0 });
    expect(quiet.relieve(0)).toBe(false);
  }, 120_000);

  it("stays within the held chains' budget while more big chains are used than it holds, and isn't renewed over and over", async () => {
    // Each chain's one later head lists as many scopes as a chain may, each with a 2 KiB key.
    const big = () =>
      Array.from({ length: 255 }, (_, index) => ({
        scope: `x:s${String(index).padStart(5, "0")}`,
        epoch: 1,
        kem: 65535,
        pk: new Uint8Array(2048).fill(index % 251),
        from: 1,
      }));
    const chains = Array.from({ length: 8 }, () => chainOf(1, big));
    const users: SignedIn[] = [];
    for (const [index, built] of chains.entries()) {
      users.push(await storedFor(`dev-${index + 3}`, built));
    }
    const one = chainWeight((chains[0]?.heads ?? []).reduce((sum, head) => sum + head.length, 0));
    const budget = 3 * one;
    const core: Core = wasmCore(await instance("local"), { renewAbove: 4 * budget, renewEveryMs: 0 });
    const relief = vi.spyOn(core, "relieve");
    const cache = new ChainCache(core, { budget });
    let highest = 0;
    for (let round = 0; round < 3; round++) {
      for (const user of users) {
        await cache.with(backend.pool, user.user, async (held) => expect(held?.ok).toBe(true));
        expect(cache.weight).toBeLessThanOrEqual(budget);
        highest = Math.max(highest, core.memoryBytes);
      }
    }
    expect(cache.size).toBeLessThanOrEqual(3);
    expect(highest).toBeLessThan(4 * budget);
    expect(relief.mock.results.filter((result) => result.value === true)).toHaveLength(0);
  }, 300_000);
});
