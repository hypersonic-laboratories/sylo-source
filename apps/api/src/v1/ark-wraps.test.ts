// The recovery wrap (rules 95 to 98) against the real backend and the real crypto core: a listed device stores the wrap its recovery words open,
// a new device signed in to the same account fetches it, recovers the account root key with the words, adds itself in a head, and its intents
// then verify at the backend like the first device's. The backend checks only what it can without the words.
import type { DevDevice, TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bearer, devSignIn, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { asApp, enrollPerson, ok, type Person, proven, register, request, sessionIntent, syloOf } from "../test/sylo.ts";

let backend: TestBackend;
let named = 0;

beforeAll(async () => {
  backend = await startBackend({ core: await realCore(), devNames: Array.from({ length: 20 }, (_, index) => `person-${index}`) });
});
afterAll(() => backend.close());

function newPerson(): Promise<Person> {
  named += 1;
  return enrollPerson(backend, `person-${named}`);
}

function putWrap(person: Person, wrap: Uint8Array): Promise<RawAnswer> {
  return backend.send(proven(person, json("PUT", "/v1/ark-wrap", { wrap: encodeBase64url(wrap) })));
}

function getWrap(token: string): Promise<RawAnswer> {
  return backend.send({ method: "GET", target: "/v1/ark-wrap", headers: [bearer(token)] });
}

function bytesOf(text: unknown): Uint8Array {
  return new Uint8Array(Buffer.from(String(text), "base64url"));
}

/** Every head the backend stores for the user, as a recovering device fetches them. */
async function chainOf(token: string): Promise<Uint8Array[]> {
  const answer = await backend.send({ method: "GET", target: "/v1/bundle", headers: [bearer(token)] });
  return ((answer.json?.heads ?? []) as string[]).map(bytesOf);
}

/** The next head after the chain's last, adding `device`: everything else as the last head has it (rule 98, step 4). */
function headAdding(person: Person, heads: readonly Uint8Array[], device: DevDevice): Uint8Array {
  const last = heads.at(-1) ?? new Uint8Array();
  const decoded = ok(person.crypto.decodeObject("bundle", last)).object;
  const vault = (decoded.ext as TapeMap | undefined)?.vault;
  const devices = [...(decoded.devices as TapeMap[]), device.deviceEntry()].sort((a, b) => Buffer.compare(a.id as Uint8Array, b.id as Uint8Array));
  const members: TapeMap = {
    seq: (decoded.seq as number) + 1,
    account: person.account,
    prev: ok(person.crypto.decodeObject("bundle", last)).id,
    at: backend.clock.now,
    devices,
    scopes: decoded.scopes as TapeMap[],
    // The vault's security version goes on, as every head after one that carried it must (crypto objects spec, rule 120).
    ...(vault === undefined ? {} : { ext: { vault } }),
  };
  return ok(device.signHead(members)).head;
}

describe("put_ark_wrap and get_ark_wrap", () => {
  it("keep the wrap a listed device makes, which a new device of the same user opens with the words and joins the account by", async () => {
    const person = await newPerson();
    const { words, wrap } = person.device.recovery(person.chain);
    const id = encodeBase64url(ok(person.crypto.decodeObject("envelope", wrap)).id);
    const stored = await putWrap(person, wrap);
    expect(stored.json).toEqual({ id, at: backend.clock.now });

    const joining = person.crypto.createDevDevice();
    const second: SignedIn = await devSignIn(backend, `person-${named}`, { identity: joining.info().identity });
    const fetched = await getWrap(second.token);
    expect(fetched.json).toEqual({ wrap: encodeBase64url(wrap), id, at: backend.clock.now });

    const heads = await chainOf(second.token);
    const chain = ok(person.crypto.openChain({ heads, pinned: { account: person.account } })).chain;
    const recovered = ok(person.crypto.recoverDevDevice({ chain, words, wrap: bytesOf(fetched.json?.wrap) })).device;
    expect(recovered.info().identity).toEqual(person.device.info().identity);
    const head = headAdding(person, heads, recovered);
    const posted = await backend.send(json("POST", "/v1/bundle", { head: encodeBase64url(head) }, [bearer(second.token)]));
    expect(posted.json).toMatchObject({ seq: 1 });
    ok(chain.extend(head));

    const joined: Person = { ...person, device: recovered, user: second, heads: [...heads, head], chain };
    const target = `/v1/devices/${encodeBase64url(recovered.info().id)}`;
    expect((await backend.send(proven(joined, json("PUT", target, { platform: "web" })))).status).toBe(200);
    const sylo = await syloOf(joined);
    expect((await register(sylo, sessionIntent(sylo).intent)).status).toBe(200);
    expect((await backend.send(asApp(person, request("GET", "/v1/devices")))).json).toEqual({
      devices: [{ device: encodeBase64url(recovered.info().id), platform: "web", at: backend.clock.now, listed: true }],
      logins: [],
    });
  });

  it("answers wrap_not_found before any wrap, and no_bundle for a user with no account", async () => {
    const person = await newPerson();
    const none = await getWrap(person.user.token);
    expect([none.status, none.json]).toEqual([404, { error: "wrap_not_found" }]);
    const fresh = await devSignIn(backend, "person-19", { identity: null });
    expect((await getWrap(fresh.token)).json).toEqual({ error: "no_bundle" });
  });

  it("replaces the wrap with new words, after which the old words don't open what's served; the same bytes again change nothing", async () => {
    const person = await newPerson();
    const first = person.device.recovery(person.chain);
    await putWrap(person, first.wrap);
    backend.clock.now += 5000;
    const second = person.device.recovery(person.chain);
    const replaced = await putWrap(person, second.wrap);
    const id = encodeBase64url(ok(person.crypto.decodeObject("envelope", second.wrap)).id);
    expect(replaced.json).toEqual({ id, at: backend.clock.now });
    const served = bytesOf((await getWrap(person.user.token)).json?.wrap);
    expect(served).toEqual(second.wrap);
    expect(person.crypto.recoverDevDevice({ chain: person.chain, words: first.words, wrap: served }).ok).toBe(false);
    expect(person.crypto.recoverDevDevice({ chain: person.chain, words: second.words, wrap: served }).ok).toBe(true);

    backend.clock.now += 5000;
    expect((await putWrap(person, second.wrap)).json).toEqual({ id, at: backend.clock.now - 5000 });
  });

  it("refuses what isn't this account's authenticated recovery wrap, in rule 96's order", async () => {
    const person = await newPerson();
    const other = await newPerson();
    const notEnvelope = await putWrap(person, new TextEncoder().encode("not an envelope"));
    expect([notEnvelope.status, notEnvelope.json]).toEqual([400, { error: "invalid_envelope", detail: "malformed" }]);

    const othersWrap = other.device.recovery(other.chain).wrap;
    expect((await putWrap(person, othersWrap)).json).toEqual({ error: "wrong_context" });
    const record = ok(
      person.device.seal({
        chain: person.chain,
        scope: "core",
        ctx: { use: "record", scope: "core", kind: "memory", id: "m1", version: 1 },
        plaintext: new Uint8Array(1),
        now: backend.clock.now,
      }),
    ).envelope;
    expect((await putWrap(person, record)).json).toEqual({ error: "wrong_context" });

    const context = { use: "ark-wrap", account: person.account, method: "recovery" };
    const unauthenticated = ok(person.chain.sealToCurrent({ scope: "core", ctx: context, plaintext: new Uint8Array(40), now: backend.clock.now })).envelope;
    expect((await putWrap(person, unauthenticated)).json).toEqual({ error: "not_authenticated" });
    expect((await getWrap(person.user.token)).json).toEqual({ error: "wrap_not_found" });
  });

  it("takes a wrap only with a listed device's proof, which a session alone can't give", async () => {
    const person = await newPerson();
    const { wrap } = person.device.recovery(person.chain);
    const bare = await backend.send(json("PUT", "/v1/ark-wrap", { wrap: encodeBase64url(wrap) }, [bearer(person.user.token)]));
    expect(bare.json).toEqual({ error: "proof_required" });
    const stranger = person.crypto.createDevDevice();
    const forged = await backend.send(proven({ ...person, device: stranger }, json("PUT", "/v1/ark-wrap", { wrap: encodeBase64url(wrap) })));
    expect(forged.json).toEqual({ error: "proof_refused", detail: "unknown_key" });
  });
});
