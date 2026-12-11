// The box's backups go with the account (the browser-box spec, rule 180; backend API spec, rule 122): the purge deletes every object of the
// account's Sylo in the store, whatever its record names, and no other Sylo's.
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import worker, { type EdgeEnv } from "./main.ts";
import { syloName } from "./session.ts";
import { syloStub } from "./sylo.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

const binding = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const bucket = (env as unknown as { readonly BOX_BACKUPS: R2Bucket }).BOX_BACKUPS;

let key: SessionKey;
let keys: string;

beforeAll(async () => {
  key = await sessionKey("session-1");
  keys = keysSecret(key);
});

beforeEach(async () => {
  await binding.fetch("https://keyrelease.internal/test/up");
});

async function purge(account: string): Promise<Response> {
  const now = Date.now();
  const token = await mintToken(key, { acct: account, aud: "purge", dev: undefined, iat: now, exp: now + 60_000 });
  const request = new Request(`https://edge.example.com/v1/purge/${account}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  return worker.fetch(request, { ...env, SESSION_TOKEN_KEYS: keys } as EdgeEnv);
}

describe("the box's backups at an account's purge", () => {
  it("are every one deleted, the account's alone", async () => {
    const account = accountOf(71);
    const other = accountOf(72);
    const place = syloStub(env, syloName(account, "main")).id.toString();
    const elsewhere = syloStub(env, syloName(other, "main")).id.toString();
    await bucket.put(`${place}/newest`, new Uint8Array(64));
    await bucket.put(`${place}/left-from-a-crash`, new Uint8Array(64));
    await bucket.put(`${elsewhere}/theirs`, new Uint8Array(64));
    const answer = await purge(account);
    expect([answer.status, await answer.json()]).toEqual([200, {}]);
    expect((await bucket.list({ prefix: `${place}/` })).objects).toEqual([]);
    expect((await bucket.list({ prefix: `${elsewhere}/` })).objects.map((object) => object.key)).toEqual([`${elsewhere}/theirs`]);
  });
});
