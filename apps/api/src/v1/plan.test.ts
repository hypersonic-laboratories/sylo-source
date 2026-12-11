// The plan (backend API spec, rule 174) and the storage it gives (rules 79 and 145), against the real backend: Free until a maintainer sets another in the
// database, read by your Sylo with no intent and by a person's computer, written by no route, and the bound on what the person's records and blobs hold.
import { PLAN_STORAGE, STORAGE_RESERVE } from "@sylo/protocol/api/rules";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memoryStore } from "../blob-store.ts";
import { startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { freshNonce } from "../test/fake-requests.ts";
import { asApp, enrollPerson, ok, type Person, proven, request, service, sessionIntent, syloOf } from "../test/sylo.ts";

let backend: TestBackend;
let named = 0;

beforeAll(async () => {
  backend = await startBackend({
    core: await realCore(),
    blobs: memoryStore(),
    devNames: Array.from({ length: 12 }, (_, index) => `plan-person-${index + 1}`),
  });
});
afterAll(() => backend.close());

function newPerson(): Promise<Person> {
  named += 1;
  return enrollPerson(backend, `plan-person-${named}`);
}

function setPlan(person: Person, plan: string): Promise<unknown> {
  return backend.pool.query("UPDATE api.users SET plan = $2 WHERE id = $1", [person.user.user, plan]);
}

async function planOf(person: Person) {
  return backend.send(service(await syloOf(person), request("GET", "/v1/plan")));
}

function putBlob(person: Person, id: string) {
  const ctx = { use: "blob", scope: "conversation", id };
  const sealed = ok(person.device.seal({ chain: person.chain, scope: "conversation", ctx, plaintext: new TextEncoder().encode(id), now: backend.clock.now }));
  return backend.send(proven(person, request("PUT", `/v1/blobs/${id}`, sealed.envelope)));
}

describe("get_plan", () => {
  it("answers Free for a person nobody set a plan for, and the plan a maintainer set, to your Sylo with no intent", async () => {
    const person = await newPerson();
    const answer = await planOf(person);
    expect([answer.status, answer.json]).toEqual([200, { plan: "free" }]);
    for (const plan of ["plus", "pro", "max", "free"]) {
      await setPlan(person, plan);
      expect((await planOf(person)).json).toEqual({ plan });
    }
  });

  it("answers each person's own plan, and no request names another", async () => {
    const person = await newPerson();
    const other = await newPerson();
    await setPlan(person, "max");
    expect((await planOf(other)).json).toEqual({ plan: "free" });
    expect((await backend.send(service(await syloOf(other), request("GET", "/v1/plan?account=someone")))).json).toEqual({ error: "invalid_request" });
  });

  it("takes no intent and no app, and refuses a request with neither signature nor token", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const { id } = sessionIntent(sylo, { reads: 1 });
    expect((await backend.send(service(sylo, request("GET", "/v1/plan"), { intent: id }))).json).toEqual({ error: "invalid_request" });
    expect((await backend.send(asApp(person, request("GET", "/v1/plan")))).json).toEqual({ error: "caller_not_allowed" });
    expect((await backend.send(request("GET", "/v1/plan"))).json).toEqual({ error: "unauthenticated" });
  });

  it("has no way to write a plan", async () => {
    const person = await newPerson();
    const sylo = await syloOf(person);
    const body = { plan: "max" };
    for (const method of ["PUT", "POST", "PATCH", "DELETE"]) {
      const asked = await backend.send(asApp(person, { ...request(method, "/v1/plan"), body: new TextEncoder().encode(JSON.stringify(body)) }));
      expect(asked.json).toEqual({ error: "not_found" });
      expect((await backend.send(service(sylo, request(method, "/v1/plan")))).json).toEqual({ error: "not_found" });
    }
    expect((await planOf(person)).json).toEqual({ plan: "free" });
  });

  it("holds no plan the spec doesn't name", async () => {
    const person = await newPerson();
    await expect(setPlan(person, "gold")).rejects.toThrow();
    expect((await planOf(person)).json).toEqual({ plan: "free" });
  });
});

describe("the storage a plan gives", () => {
  it("is what get_usage says for each plan, with the same reserve", async () => {
    const person = await newPerson();
    for (const [plan, limit] of [
      ["free", 5_000_000_000],
      ["plus", 25_000_000_000],
      ["pro", 100_000_000_000],
      ["max", 100_000_000_000],
    ] as const) {
      await setPlan(person, plan);
      expect((await backend.send(asApp(person, request("GET", "/v1/usage")))).json).toEqual({
        used: 0,
        limit,
        reserve: STORAGE_RESERVE,
        memory: 0,
        files: 0,
        extra: 0,
      });
      expect(PLAN_STORAGE[plan]).toBe(limit);
    }
  });

  it("bounds what a person holds at their plan's own quota, a write that grows it refused past it and a delete never", async () => {
    const person = await newPerson();
    const free = PLAN_STORAGE.free - STORAGE_RESERVE;
    const plus = PLAN_STORAGE.plus - STORAGE_RESERVE;
    const held = async (bytes: number) =>
      backend.pool.query("UPDATE api.blobs SET payload = $2 WHERE user_id = $1 AND id = 'filler'", [person.user.user, bytes]);
    await backend.pool.query(
      "INSERT INTO api.blobs (user_id, id, scope, digest, first_size, first_at, payload, header, kid, object, payload_start, at) " +
        "VALUES ($1, 'filler', 'conversation', $2, 1, 0, $3, $4, $2, 'filler', 1, 0)",
      [person.user.user, Buffer.alloc(32, 1), free, Buffer.from([1])],
    );
    expect((await putBlob(person, "on-free")).json).toEqual({ error: "quota_exceeded" });

    await setPlan(person, "plus");
    expect((await putBlob(person, "on-plus")).status).toBe(200);
    await held(plus);
    expect((await putBlob(person, "past-plus")).json).toEqual({ error: "quota_exceeded" });

    await setPlan(person, "max");
    expect((await putBlob(person, "on-max")).status).toBe(200);

    // A plan lowered leaves what is held: nothing grows, and a delete still goes.
    await setPlan(person, "free");
    expect((await putBlob(person, "back-on-free")).json).toEqual({ error: "quota_exceeded" });
    const idem = encodeBase64url(freshNonce());
    expect((await backend.send(proven(person, request("DELETE", `/v1/blobs/on-max?idem=${idem}`)))).status).toBe(200);
  });
});
