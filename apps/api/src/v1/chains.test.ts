// Users' chains held in the core between requests: checked against the database on every use, caught up with heads stored elsewhere, opened
// again when they differ, and dropped past the cache's size. The fake core counts what it opens; the real core's cost is enroll.test.ts's.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { devSignIn, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { FakeCore, fakeHead, fakeHeadId } from "../test/fake-core.ts";
import { appWrite, deviceId, enroll, postHead } from "../test/fake-requests.ts";
import { MAX_CHAIN_BYTES, MAX_HEADS } from "./bundle.ts";
import { ChainCache, chainWeight } from "./chains.ts";

const A = deviceId(1);

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function backendWith(core: FakeCore): Promise<TestBackend> {
  const backend = await startBackend({ core, devNames: ["dev-a", "dev-b", "dev-c"] });
  backends.push(backend);
  return backend;
}

/** Stores heads as another replica would: straight into the table, past this process's cache. */
async function storeElsewhere(backend: TestBackend, userId: string, heads: readonly Uint8Array[], from: number): Promise<void> {
  for (const [index, head] of heads.entries()) {
    await backend.pool.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, 0)", [
      userId,
      from + index,
      fakeHeadId(head),
      head,
    ]);
  }
}

const putDevice = (backend: TestBackend, token: string) =>
  appWrite(backend, token, A, { method: "PUT", target: `/v1/devices/${A}`, headers: [["content-type", "application/json"]], body: '{"platform":"ios"}' });

describe("held chains", () => {
  it("open a chain once, then take each new head alone", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [A]);
    for (let seq = 1; seq <= 20; seq++) {
      expect((await postHead(backend, user.token, { seq, devices: [A] })).status).toBe(200);
    }
    // The genesis is checked alone; the chain is opened once, from its one stored head, and extended after.
    expect(core.headsOpened).toBe(1);
    expect((await backend.send(putDevice(backend, user.token))).status).toBe(200);
    expect(core.headsOpened).toBe(1);
  });

  it("catch up with heads another replica stored, and open again from the database when what they hold differs", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const user = await devSignIn(backend, "dev-b");
    await enroll(backend, user, [A]);
    expect((await postHead(backend, user.token, { seq: 1, devices: [A] })).status).toBe(200);
    await storeElsewhere(
      backend,
      user.user,
      [2, 3, 4].map((seq) => fakeHead({ seq, devices: [A] })),
      2,
    );
    expect((await postHead(backend, user.token, { seq: 5, devices: [A] })).json).toMatchObject({ seq: 5 });
    expect(core.headsOpened).toBe(1);
    // A head this process holds that the database doesn't (its transaction rolled back elsewhere): the chain is opened again.
    await backend.pool.query("DELETE FROM api.bundle_heads WHERE user_id = $1 AND seq = 5", [user.user]);
    await storeElsewhere(backend, user.user, [fakeHead({ seq: 5, devices: [A], salt: "other" })], 5);
    expect((await postHead(backend, user.token, { seq: 6, devices: [A] })).status).toBe(200);
    expect(core.headsOpened).toBe(1 + 6);
  });

  it("keep at most their size, dropping the least recently used", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const cache = new ChainCache(core, { capacity: 2 });
    const users = await Promise.all(["dev-a", "dev-b", "dev-c"].map((name) => devSignIn(backend, name)));
    for (const [index, user] of users.entries()) {
      await enroll(backend, user, [A], String(index));
      await cache.with(backend.pool, user.user, async (held) => expect(held?.ok).toBe(true));
    }
    expect(core.chainsHeld).toBe(2);
    const before = core.headsOpened;
    await cache.with(backend.pool, users[2]?.user ?? "", async () => undefined);
    expect(core.headsOpened).toBe(before);
    await cache.with(backend.pool, users[0]?.user ?? "", async () => undefined);
    expect(core.headsOpened).toBe(before + 1);
  });

  it("open a chain again once the core's instance was replaced, as after a broken contract", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [A]);
    expect((await postHead(backend, user.token, { seq: 1, devices: [A] })).status).toBe(200);
    expect(core.headsOpened).toBe(1);
    core.renew();
    expect((await postHead(backend, user.token, { seq: 2, devices: [A] })).status).toBe(200);
    expect(core.headsOpened).toBe(1 + 2);
    expect(core.chainsHeld).toBe(1);
    // Replaced while the cache was reading heads to catch up: the chain is opened again rather than extended dead.
    await storeElsewhere(backend, user.user, [fakeHead({ seq: 3, devices: [A] })], 3);
    const cache = new ChainCache(core);
    await cache.with(backend.pool, user.user, async () => undefined);
    await storeElsewhere(backend, user.user, [fakeHead({ seq: 4, devices: [A] })], 4);
    const renewing = {
      query: async (text: string, values: unknown[]) => {
        const result = await backend.pool.query(text, values);
        if (text.includes("seq >= $2")) {
          core.renew();
        }
        return result;
      },
    } as Pick<pg.Pool, "query">;
    const opened = core.headsOpened;
    await cache.with(renewing, user.user, async (held) => expect(held?.ok === true && held.chain.seq).toBe(4));
    expect(core.headsOpened).toBe(opened + 5);
  });

  it("let one use of a user's chain at a time, in the order they came", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [A]);
    const cache = new ChainCache(core);
    const order: string[] = [];
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = cache.with(backend.pool, user.user, async () => {
      order.push("first in");
      await gate;
      order.push("first out");
    });
    // A use takes its connection before its turn, and two new connections can come in either order: the first is let in before the second asks.
    await vi.waitFor(() => expect(order).toEqual(["first in"]), { timeout: 20_000 });
    const fast = cache.with(backend.pool, user.user, async () => {
      order.push("second");
    });
    // The first use holds the gate shut until the second would have run, were they not taken one at a time.
    for (let wait = 0; wait < 100 && !order.includes("second"); wait++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    release();
    await Promise.all([slow, fast]);
    expect(order).toEqual(["first in", "first out", "second"]);
  });

  it("open a stored chain pinned to the user's account and newest stored head, and refuse one whose stored head isn't the pinned one", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const user = await devSignIn(backend, "dev-a");
    const account = await enroll(backend, user, [A]);
    await storeElsewhere(backend, user.user, [fakeHead({ seq: 1, devices: [A] }), fakeHead({ seq: 2, devices: [A] })], 1);
    expect((await backend.send(putDevice(backend, user.token))).status).toBe(200);
    expect(core.pinsGiven).toEqual([{ account, seq: 2, head: fakeHeadId(fakeHead({ seq: 2, devices: [A] })) }]);
    // A stored head whose recorded id isn't its own: the chain opened from the database is refused, as no pin matches it.
    await backend.pool.query("UPDATE api.bundle_heads SET id = $2 WHERE user_id = $1 AND seq = 2", [user.user, new Uint8Array(32).fill(9)]);
    const cache = new ChainCache(core);
    const held = await cache.with(backend.pool, user.user, async (chain) => chain);
    expect(held).toEqual({ ok: false, code: "bundle_fork" });
    expect(core.pinsGiven.every((pin) => pin !== null)).toBe(true);
  });
});

describe("held chains and the core's memory", () => {
  // Each user's chain: the genesis enroll stores, then one head of `pad` more bytes.
  async function heavyUsers(backend: TestBackend, names: readonly string[], pad: number): Promise<SignedIn[]> {
    const users: SignedIn[] = [];
    for (const [index, name] of names.entries()) {
      const user = await devSignIn(backend, name);
      await enroll(backend, user, [A], String(index));
      const head = fakeHead({ seq: 1, devices: [A], pad, salt: String(index) });
      await storeElsewhere(backend, user.user, [head], 1);
      users.push(user);
    }
    return users;
  }

  it("weigh held chains by their heads' bytes, dropping the least recently used past the budget, never one a use holds", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const users = await heavyUsers(backend, ["dev-a", "dev-b", "dev-c"], 100_000);
    const { rows } = await backend.pool.query("SELECT sum(octet_length(head))::int AS bytes FROM api.bundle_heads WHERE user_id = $1", [users[0]?.user]);
    const one = chainWeight(Number(rows[0]?.bytes));
    // Room for two such chains, not three.
    const cache = new ChainCache(core, { budget: 2 * one + 1_000 });
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = cache.with(backend.pool, users[0]?.user ?? "", async (held) => {
      await gate;
      // Still the core's: it would refuse a chain dropped under this use.
      return held?.ok === true && held.chain.verifyRequestProof(new Uint8Array(), new Uint8Array());
    });
    for (let wait = 0; wait < 100 && cache.size === 0; wait++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    for (const user of users.slice(1)) {
      await cache.with(backend.pool, user.user, async () => undefined);
      expect(cache.weight).toBeLessThanOrEqual(2 * one + 1_000);
    }
    expect(core.chainsHeld).toBe(2);
    release();
    expect(await busy).toEqual({ ok: false, code: "malformed" });
  });

  it("weigh a head a use adds to its chain, as the heads stored with it", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [A]);
    const cache = new ChainCache(core);
    await cache.with(backend.pool, user.user, async () => undefined);
    const before = cache.weight;
    const head = fakeHead({ seq: 1, devices: [A], pad: 50_000 });
    await cache.with(backend.pool, user.user, async (held) => expect(held?.ok === true && held.chain.extend(head).ok).toBe(true));
    expect(cache.weight - before).toBeGreaterThanOrEqual(Math.floor(2.5 * head.length));
  });

  it("let the core give its memory back once no use is running, and open every chain again after", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const users = await heavyUsers(backend, ["dev-a", "dev-b"], 10);
    const cache = new ChainCache(core);
    await cache.with(backend.pool, users[0]?.user ?? "", async () => undefined);
    core.memoryBytes = 100;
    core.relieveAbove = 50;
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const busy = cache.with(backend.pool, users[0]?.user ?? "", () => gate);
    await cache.with(backend.pool, users[1]?.user ?? "", async () => undefined);
    // A use still running: no relief while it may call its chain.
    expect(core.relieved).toBe(0);
    release();
    await busy;
    expect([core.relieved, cache.size, cache.weight]).toEqual([1, 0, 0]);
    const opened = core.headsOpened;
    await cache.with(backend.pool, users[0]?.user ?? "", async (held) => expect(held?.ok).toBe(true));
    expect(core.headsOpened).toBe(opened + 2);
  });

  it("free a held chain whose catching up failed, rather than leave it in the core", async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const user = await devSignIn(backend, "dev-a");
    await enroll(backend, user, [A]);
    const cache = new ChainCache(core);
    await cache.with(backend.pool, user.user, async () => undefined);
    expect(core.chainsHeld).toBe(1);
    await storeElsewhere(backend, user.user, [fakeHead({ seq: 1, devices: [A] })], 1);
    const failing = {
      query: async (text: string, values: unknown[]) => {
        if (text.includes("seq >= $2")) {
          throw new Error("the connection dropped");
        }
        return backend.pool.query(text, values);
      },
    } as Pick<pg.Pool, "query">;
    await expect(cache.with(failing, user.user, async () => undefined)).rejects.toThrow("the connection dropped");
    expect([core.chainsHeld, cache.size]).toEqual([0, 0]);
  });
});

describe("a user's chain caps", () => {
  it(`refuses a head past ${MAX_HEADS} heads, and past ${MAX_CHAIN_BYTES} bytes of heads, with quota_exceeded`, async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    const counted = await devSignIn(backend, "dev-a");
    await enroll(backend, counted, [A]);
    const many = Array.from({ length: MAX_HEADS - 1 }, (_, index) => fakeHead({ seq: index + 1, devices: [A] }));
    await storeElsewhere(backend, counted.user, many, 1);
    expect((await postHead(backend, counted.token, { seq: MAX_HEADS, devices: [A] })).json).toEqual({ error: "quota_exceeded" });
    const sized = await devSignIn(backend, "dev-b");
    await enroll(backend, sized, [A], "sized");
    const big = [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => fakeHead({ seq, devices: [A], pad: 2_097_000 }));
    await storeElsewhere(backend, sized.user, big, 1);
    const last = fakeHead({ seq: 9, devices: [A], pad: 2_097_000 });
    expect((await postHead(backend, sized.token, last)).json).toEqual({ error: "quota_exceeded" });
    expect((await postHead(backend, sized.token, { seq: 9, devices: [A] })).json).toMatchObject({
      seq: 9,
      id: encodeBase64url(fakeHeadId(fakeHead({ seq: 9, devices: [A] }))),
    });
  });

  it(`takes a head that brings the stored heads to exactly ${MAX_CHAIN_BYTES} bytes, and refuses one a byte longer`, async () => {
    const core = new FakeCore();
    const backend = await backendWith(core);
    for (const [name, over] of [
      ["dev-a", 0],
      ["dev-b", 1],
    ] as const) {
      const user = await devSignIn(backend, name);
      await enroll(backend, user, [A], name);
      await storeElsewhere(
        backend,
        user.user,
        [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => fakeHead({ seq, devices: [A], pad: 2_096_000, salt: name })),
        1,
      );
      const { rows } = await backend.pool.query("SELECT sum(octet_length(head))::int AS bytes FROM api.bundle_heads WHERE user_id = $1", [user.user]);
      const room = MAX_CHAIN_BYTES - Number(rows[0]?.bytes);
      const base = fakeHead({ seq: 9, devices: [A], salt: name }).length;
      const last = fakeHead({ seq: 9, devices: [A], salt: name, pad: room - base + over });
      expect(last.length).toBe(room + over);
      const answer = (await postHead(backend, user.token, last)).json;
      expect(answer).toEqual(over === 0 ? { seq: 9, id: encodeBase64url(fakeHeadId(last)) } : { error: "quota_exceeded" });
    }
  });
});
