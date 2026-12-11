// Rule 178 against the real backend, with the fake core's heads and proofs: a block of any account but one's own, retries, the limit, the list
// in its order and pages, and that nothing answers anyone but the blocker. What a block does in this version is keep an invite between the two
// accounts from opening (the people spec, rule 19): `blockedEitherWay` is that check, which the invite routes take up (invites.test.ts).
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, START, startBackend, type TestBackend } from "../test/backend.ts";
import { person, read, write } from "../test/people.ts";
import { blockedEitherWay } from "./blocks.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function started(): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c"] });
  backends.push(backend);
  return backend;
}

/** An account id the backend holds no account for: 32 bytes from a number. */
const unheld = (fill: number) => encodeBase64url(new Uint8Array(32).fill(fill));

describe("put_block and delete_block", () => {
  it("blocks an account, answers when it was first stored on a retry, and removes it with one or none", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const first = await write(backend, ana, "PUT", `/v1/blocks/${ben.id}`);
    expect([first.status, first.json]).toEqual([200, { account: ben.id, at: START }]);
    backend.clock.now += 5000;
    const again = await write(backend, ana, "PUT", `/v1/blocks/${ben.id}`);
    expect([again.status, again.json]).toEqual([200, { account: ben.id, at: START }]);
    expect((await read(backend, ana, "/v1/blocks")).json).toEqual({ blocks: [{ account: ben.id, at: START }] });
    for (let time = 0; time < 2; time += 1) {
      const removed = await write(backend, ana, "DELETE", `/v1/blocks/${ben.id}`);
      expect([removed.status, removed.json]).toEqual([200, {}]);
    }
    expect((await read(backend, ana, "/v1/blocks")).json).toEqual({ blocks: [] });
  });

  it("blocks an account the backend doesn't hold just the same, so the answer says nothing of whether it exists", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const answer = await write(backend, ana, "PUT", `/v1/blocks/${unheld(9)}`);
    expect([answer.status, answer.json]).toEqual([200, { account: unheld(9), at: START }]);
  });

  it("refuses the user's own account, an id that isn't 32 bytes, no request proof, and a user with no account", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    expect((await write(backend, ana, "PUT", `/v1/blocks/${ana.id}`)).json).toEqual({ error: "own_account" });
    expect((await write(backend, ana, "PUT", `/v1/blocks/${encodeBase64url(new Uint8Array(31))}`)).json).toEqual({ error: "invalid_request" });
    const unproven = await backend.send({ method: "PUT", target: `/v1/blocks/${unheld(3)}`, headers: [bearer(ana.token)] });
    expect([unproven.status, unproven.json]).toEqual([401, { error: "proof_required" }]);
    const fresh = await backend.send({ method: "GET", target: "/v1/blocks", headers: [bearer((await devSignIn(backend, "dev-c")).token)] });
    expect([fresh.status, fresh.json]).toEqual([409, { error: "no_bundle" }]);
    expect((await read(backend, ana, "/v1/blocks")).json).toEqual({ blocks: [] });
  });

  it("refuses a new block past 5000 held, and still answers one already held", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    // 5000 blocks of accounts no one holds: the SHA-256 of each number's bytes.
    // biome-ignore lint/security/noSecrets: a query, not a secret.
    const fill = "INSERT INTO api.blocks (user_id, blocked, at) SELECT $1, sha256(int4send(n)), $2 FROM generate_series(1, 5000) AS n";
    await backend.pool.query(fill, [ana.user, START]);
    const refused = await write(backend, ana, "PUT", `/v1/blocks/${unheld(1)}`);
    expect([refused.status, refused.json]).toEqual([409, { error: "too_many_blocks" }]);
    const { rows } = await backend.pool.query("SELECT blocked FROM api.blocks WHERE user_id = $1 LIMIT 1", [ana.user]);
    const held = encodeBase64url(rows[0].blocked);
    expect((await write(backend, ana, "PUT", `/v1/blocks/${held}`)).json).toEqual({ account: held, at: START });
    expect(await write(backend, ana, "DELETE", `/v1/blocks/${held}`).then((answer) => answer.status)).toBe(200);
    expect((await write(backend, ana, "PUT", `/v1/blocks/${unheld(1)}`)).status).toBe(200);
  });
});

describe("list_blocks", () => {
  it("answers the user's own blocks by the blocked id's bytes, in pages after an id, with next while more follow", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ids = [7, 1, 200, 3].map(unheld);
    for (const id of ids) {
      expect((await write(backend, ana, "PUT", `/v1/blocks/${id}`)).status).toBe(200);
    }
    const sorted = [1, 3, 7, 200].map(unheld);
    const first = await read(backend, ana, "/v1/blocks?limit=2");
    expect(first.json).toEqual({ blocks: sorted.slice(0, 2).map((account) => ({ account, at: START })), next: sorted[1] });
    const second = await read(backend, ana, `/v1/blocks?after=${sorted[1]}&limit=2`);
    expect(second.json).toEqual({ blocks: sorted.slice(2).map((account) => ({ account, at: START })) });
    for (const query of ["limit=1001", "limit=0", "after=x"]) {
      expect((await read(backend, ana, `/v1/blocks?${query}`)).json, query).toEqual({ error: "invalid_request" });
    }
  });

  it("tells no one but the blocker: the blocked person's list holds only their own blocks", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    expect((await write(backend, ana, "PUT", `/v1/blocks/${ben.id}`)).status).toBe(200);
    expect((await read(backend, ben, "/v1/blocks")).json).toEqual({ blocks: [] });
  });
});

describe("what a block does: an invite between the two never opens (the people spec, rule 19)", () => {
  it("holds either way round, for the blocker and for the blocked, and not for anyone else or after the block is removed", async () => {
    const backend = await started();
    const ana = await person(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await person(backend, "dev-c");
    const asUser = (who: typeof ana) => ({ id: who.user, account: who.account });
    expect(await blockedEitherWay(backend.pool, asUser(ana), ben.account)).toBe(false);
    expect((await write(backend, ana, "PUT", `/v1/blocks/${ben.id}`)).status).toBe(200);
    expect(await blockedEitherWay(backend.pool, asUser(ana), ben.account)).toBe(true);
    expect(await blockedEitherWay(backend.pool, asUser(ben), ana.account)).toBe(true);
    expect(await blockedEitherWay(backend.pool, asUser(cy), ana.account)).toBe(false);
    expect(await blockedEitherWay(backend.pool, asUser(ben), cy.account)).toBe(false);
    expect((await write(backend, ana, "DELETE", `/v1/blocks/${ben.id}`)).status).toBe(200);
    expect(await blockedEitherWay(backend.pool, asUser(ben), ana.account)).toBe(false);
  });
});
