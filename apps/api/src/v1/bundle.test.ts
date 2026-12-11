// Rules 20 to 23 against the real backend, with the fake core deciding what decodes and verifies.
import { parseSessionToken } from "@sylo/protocol/api/session-token";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, emailSignIn, json, startBackend, type TestBackend } from "../test/backend.ts";
import { fakeHead, fakeHeadId } from "../test/fake-core.ts";
import { deviceId, postHead, serviceRequest } from "../test/fake-requests.ts";
import { BUNDLE_PAGE_BYTES, WEB_UNTIL_MAX } from "./bundle.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function backendWith(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"], ...options });
  backends.push(backend);
  return backend;
}

const A = deviceId(1);
const B = deviceId(2);

describe("post_bundle_head", () => {
  it("starts the account with a genesis, and the next session token carries it", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    const genesis = fakeHead({ seq: 0, devices: [A] });
    const answer = await postHead(backend, user.token, genesis);
    expect(answer.json).toEqual({ seq: 0, id: encodeBase64url(fakeHeadId(genesis)) });
    const renewed = await backend.send(json("POST", "/auth/token", { session: user.session }));
    const token = parseSessionToken(String(renewed.json?.backendToken));
    expect(token.ok && token.claims).toMatchObject({ acct: encodeBase64url(fakeHeadId(genesis)), slot: "main" });
  });

  it("takes the next head, and the same head again with the same answer, changing nothing", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A] }));
    const next = fakeHead({ seq: 1, devices: [A, B] });
    const first = await postHead(backend, user.token, next);
    const again = await postHead(backend, user.token, next);
    expect(again.json).toEqual(first.json);
    const stored = await backend.pool.query("SELECT count(*)::int AS heads FROM api.bundle_heads");
    expect(stored.rows[0]).toEqual({ heads: 2 });
  });

  it("refuses in rule 22's order: decoding, then the seq, then the chain, then the account", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    expect((await postHead(backend, user.token, fakeHead({ seq: 1, devices: [A], undecodable: "non_canonical" }))).json).toEqual({
      error: "bundle_refused",
      detail: "non_canonical",
    });
    expect((await postHead(backend, user.token, fakeHead({ seq: 1, devices: [A], refuse: "bad_signature" }))).json).toEqual({
      error: "bundle_refused",
      detail: "chain_broken",
    });
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A], refuse: "invalid_key" }))).json).toEqual({
      error: "bundle_refused",
      detail: "invalid_key",
    });
    await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A] }));
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [B] }))).json).toEqual({ error: "head_conflict" });
    expect((await postHead(backend, user.token, fakeHead({ seq: 2, devices: [A] }))).json).toEqual({ error: "bundle_refused", detail: "chain_broken" });
    expect((await postHead(backend, user.token, fakeHead({ seq: 1, devices: [A], refuse: "epoch_key_changed" }))).json).toEqual({
      error: "bundle_refused",
      detail: "epoch_key_changed",
    });
  });

  it("checks the chain before the identity the sign-in named, as rule 22 orders them", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    const other = encodeBase64url(new Uint8Array(32).fill(8));
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A], refuse: "bad_signature", identity: other }))).json).toEqual({
      error: "bundle_refused",
      detail: "bad_signature",
    });
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A], identity: other }))).json).toEqual({
      error: "bundle_refused",
      detail: "key_mismatch",
    });
  });

  it("pins a genesis to the account a user's record already names, and fails, not stores, where its update finds no row", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    // A record that names an account but holds none of its heads, as a restore that lost them would leave it.
    const own = fakeHead({ seq: 0, devices: [A], salt: "own" });
    await backend.pool.query("UPDATE api.users SET account = $2 WHERE id = $1", [user.user, fakeHeadId(own)]);
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A], salt: "other" }))).json).toEqual({
      error: "bundle_refused",
      detail: "wrong_account",
    });
    const answer = await postHead(backend, user.token, own);
    expect([answer.status, answer.json]).toEqual([500, { error: "internal" }]);
    const { rows } = await backend.pool.query("SELECT count(*)::int AS heads FROM api.bundle_heads WHERE user_id = $1", [user.user]);
    expect(rows[0]).toEqual({ heads: 0 });
  });

  it("gives an account to one user only", async () => {
    const backend = await backendWith();
    const a = await devSignIn(backend, "dev-a");
    const b = await devSignIn(backend, "dev-b");
    const genesis = fakeHead({ seq: 0, devices: [A] });
    expect((await postHead(backend, a.token, genesis)).status).toBe(200);
    const taken = await postHead(backend, b.token, genesis);
    expect([taken.status, taken.json]).toEqual([409, { error: "account_taken" }]);
  });

  it("gives an account to one of two users posting its genesis at once", async () => {
    const backend = await backendWith();
    const [a, b] = await Promise.all([devSignIn(backend, "dev-a"), devSignIn(backend, "dev-b")]);
    const genesis = fakeHead({ seq: 0, devices: [A], salt: "race" });
    const answers = await Promise.all([postHead(backend, a.token, genesis), postHead(backend, b.token, genesis)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(answers.find((answer) => answer.status === 409)?.json).toEqual({ error: "account_taken" });
    const { rows } = await backend.pool.query("SELECT count(*)::int AS heads FROM api.bundle_heads");
    expect(rows[0]).toEqual({ heads: 1 });
  });

  it("takes one of two heads posted at once for one seq, and gives the other head_conflict", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A] }));
    const answers = await Promise.all(["x", "y", "z", "w"].map((salt) => postHead(backend, user.token, fakeHead({ seq: 1, devices: [A], salt }))));
    expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
    expect(answers.filter((answer) => answer.json?.error === "head_conflict")).toHaveLength(3);
  });

  it("answers the same head posted twice at once the same both times", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    const genesis = fakeHead({ seq: 0, devices: [A] });
    const answers = await Promise.all([postHead(backend, user.token, genesis), postHead(backend, user.token, genesis)]);
    expect(answers.map((answer) => answer.json)).toEqual([answers[0]?.json, answers[0]?.json]);
    expect(answers[0]?.status).toBe(200);
  });

  it("refuses a head whose web entry lasts past the backend's clock and 31 days (rule 22), before the chain, and takes it at the limit", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    const limit = backend.clock.now + WEB_UNTIL_MAX;
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A], webUntil: [limit + 1], refuse: "bad_signature" }))).json).toEqual({
      error: "bundle_refused",
      detail: "wrong_until",
    });
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A, B], webUntil: [limit - 1, limit] }))).status).toBe(200);
    // A later head is held to the same limit, and refusing it leaves the chain as it was.
    expect((await postHead(backend, user.token, fakeHead({ seq: 1, devices: [A, B], webUntil: [limit + 1] }))).json).toEqual({
      error: "bundle_refused",
      detail: "wrong_until",
    });
    expect((await postHead(backend, user.token, fakeHead({ seq: 1, devices: [A, B], webUntil: [limit] }))).status).toBe(200);
    backend.clock.now += 1;
    expect((await postHead(backend, user.token, fakeHead({ seq: 2, devices: [A, B], webUntil: [limit + 1] }))).status).toBe(200);
  });

  it("verifies as a production verifier in production, so a dev device is refused there", async () => {
    const backend = await backendWith({ deployment: "production" });
    const user = await emailSignIn(backend, "person@example.com");
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A], dev: true }))).json).toEqual({
      error: "bundle_refused",
      detail: "dev_device",
    });
    expect((await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A] }))).status).toBe(200);
  });

  it("needs no request proof, and takes no service caller", async () => {
    const backend = await backendWith();
    const user = await devSignIn(backend, "dev-a");
    const account = fakeHeadId(fakeHead({ seq: 0, devices: [A] }));
    await postHead(backend, user.token, fakeHead({ seq: 0, devices: [A] }));
    const head = JSON.stringify({ head: encodeBase64url(fakeHead({ seq: 1, devices: [A] })) });
    const signed = await backend.send(serviceRequest(backend, { method: "POST", target: "/v1/bundle", account, body: head }));
    expect(signed.json).toEqual({ error: "caller_not_allowed" });
  });
});

describe("get_bundle", () => {
  async function chainOf(backend: TestBackend, heads: number, pad = 0) {
    const user = await devSignIn(backend, "dev-a");
    const posted: Uint8Array[] = [];
    for (let seq = 0; seq < heads; seq++) {
      const head = fakeHead({ seq, devices: [A], pad });
      posted.push(head);
      const answer = await postHead(backend, user.token, head);
      expect(answer.status).toBe(200);
    }
    return { user, posted, account: fakeHeadId(posted[0] ?? new Uint8Array()) };
  }

  it("serves the heads from `from` on, at most `limit`, with `next` exactly when a later head exists", async () => {
    const backend = await backendWith();
    const { user, posted } = await chainOf(backend, 5);
    const page = async (target: string) => (await backend.send({ method: "GET", target, headers: [bearer(user.token)] })).json;
    const encoded = posted.map((head) => encodeBase64url(head));
    expect(await page("/v1/bundle")).toEqual({ heads: encoded });
    expect(await page(`/v1/bundle?${"from=1&limit=2"}`)).toEqual({ heads: encoded.slice(1, 3), next: 3 });
    expect(await page(`/v1/bundle?${"limit=2&from=3"}`)).toEqual({ heads: encoded.slice(3) });
    expect(await page(`/v1/bundle?${"from=5"}`)).toEqual({ heads: [] });
  });

  // Builds a chain of four 1.5 MB heads: about 5 s alone, past 30 s on a busy CI runner.
  it("stops a page before its heads would pass 4 MiB", async () => {
    const backend = await backendWith();
    const { user, posted } = await chainOf(backend, 4, 1_500_000);
    const first = await backend.send({ method: "GET", target: "/v1/bundle", headers: [bearer(user.token)] });
    expect(first.json).toMatchObject({ next: 2 });
    expect((first.json?.heads as string[] | undefined)?.map((head) => decodeBase64url(head))).toEqual(posted.slice(0, 2));
    const rest = await backend.send({ method: "GET", target: `/v1/bundle?${"from=2"}`, headers: [bearer(user.token)] });
    expect(rest.json).toEqual({ heads: posted.slice(2).map((head) => encodeBase64url(head)) });
    expect(BUNDLE_PAGE_BYTES).toBe(4_194_304);
  }, 90_000);

  // Posts about 8.4 MB of heads across two backends: slower still than the one above.
  it("fills a page to exactly 4 MiB, and stops at one byte more", async () => {
    // A fake head of exactly `bytes` bytes: its padding makes up the rest.
    const sized = (seq: number, bytes: number, salt: string) =>
      fakeHead({ seq, devices: [A], salt, pad: bytes - fakeHead({ seq, devices: [A], salt }).length });
    for (const [extra, expected] of [
      [0, { count: 3 }],
      [1, { count: 2, next: 2 }],
    ] as const) {
      const backend = await backendWith();
      const user = await devSignIn(backend, "dev-a");
      const heads = [sized(0, 2_097_152, "a"), sized(1, 2_097_052, "b"), sized(2, 100 + extra, "c")];
      for (const head of heads) {
        expect((await postHead(backend, user.token, head)).status).toBe(200);
      }
      const page = await backend.send({ method: "GET", target: "/v1/bundle", headers: [bearer(user.token)] });
      expect((page.json?.heads as unknown[] | undefined)?.length).toBe(expected.count);
      expect(page.json?.next).toBe("next" in expected ? expected.next : undefined);
    }
  }, 90_000);

  it("serves a service caller the chain of the account it names, with no intent", async () => {
    const backend = await backendWith();
    const { posted, account } = await chainOf(backend, 2);
    const answer = await backend.send(serviceRequest(backend, { method: "GET", target: "/v1/bundle", account }));
    expect(answer.json).toEqual({ heads: posted.map((head) => encodeBase64url(head)) });
  });
});
