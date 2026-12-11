// Intents leave the backend a day after they end (rule 29 keeps them until their exp): the sweep forgets those and nothing else, a use of a
// swept one answers as for an intent never registered, and a root stays while a renewal of it is live. With the real crypto core.
import type { TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { SWEEP_BATCH } from "../db/sweep.ts";
import { startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { freshNonce } from "../test/fake-requests.ts";
import {
  changeset,
  enrollPerson,
  HOUR,
  ok,
  openKeys,
  type Person,
  recordContext,
  register,
  request,
  type Sylo,
  service,
  sessionIntent,
  syloChain,
  syloOf,
} from "../test/sylo.ts";
import { INTENT_KEEP_MS, sweepIntents } from "./intents.ts";

const DAY = 24 * HOUR;
const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function backendWith(): Promise<TestBackend> {
  const backend = await startBackend({ core: await realCore() });
  backends.push(backend);
  return backend;
}

async function personAndSylo(backend: TestBackend): Promise<{ readonly person: Person; readonly sylo: Sylo }> {
  const person = await enrollPerson(backend, "dev-test");
  return { person, sylo: await syloOf(person) };
}

function syloGet(sylo: Sylo, intent: Uint8Array, target: string) {
  return sylo.person.backend.send(service(sylo, request("GET", target), { intent }));
}

async function registeredIds(backend: TestBackend): Promise<string[]> {
  const { rows } = await backend.pool.query("SELECT id FROM api.intents ORDER BY number");
  return rows.map((row: { id: Uint8Array }) => encodeBase64url(row.id));
}

/** A routine or a renewal of one, signed by the person's device over the core scope at epoch 1. */
function signIntent(person: Person, members: TapeMap): { readonly intent: Uint8Array; readonly id: Uint8Array } {
  const role = members.kind === "routine" ? "passcode" : "background";
  const base = { account: person.account, bundle: person.chain.last().head, scopes: [{ scope: "core", epoch: 1 }] };
  const intent = ok(person.device.sign("intent", { ...base, ...members }, role)).signed;
  return { intent, id: ok(person.crypto.decodeObject("intent", intent)).id };
}

const m1 = { scope: "core", kind: "memory", id: "m1", version: 1 };
const TARGET = "/v1/records/core/memory/m1";

describe("a hands intent", () => {
  it("is never registered: it opens no data and has no read budget", async () => {
    const backend = await backendWith();
    const { person, sylo } = await personAndSylo(backend);
    const now = backend.clock.now;
    const members = {
      kind: "hands",
      account: person.account,
      bundle: person.chain.last().head,
      scopes: [],
      nbf: now,
      exp: now + 7 * DAY,
      browser: Uint8Array.from([4, ...new Array<number>(64).fill(7)]),
    };
    const hands = ok(person.device.sign("intent", members, "passcode")).signed;
    expect((await register(sylo, hands)).json).toEqual({ error: "intent_refused", detail: "wrong_audience" });
    expect(await registeredIds(backend)).toEqual([]);
  });
});

describe("sweepIntents", () => {
  it("forgets an intent a day past its exp and not a millisecond sooner; a use of it then answers as one never registered", async () => {
    const backend = await backendWith();
    const { sylo } = await personAndSylo(backend);
    const { intent, id } = sessionIntent(sylo);
    expect((await register(sylo, intent)).status).toBe(200);
    backend.clock.now += HOUR + INTENT_KEEP_MS;
    expect(await sweepIntents(backend.pool, backend.clock.now)).toBe(0);
    expect((await syloGet(sylo, id, TARGET)).json).toEqual({ error: "intent_refused", detail: "expired" });
    backend.clock.now += 1;
    expect(await sweepIntents(backend.pool, backend.clock.now)).toBe(1);
    expect(await registeredIds(backend)).toEqual([]);
    expect((await syloGet(sylo, id, TARGET)).json).toEqual({ error: "unknown_intent" });
    // Registering it again is refused as it was before the sweep: it has ended.
    expect((await register(sylo, intent)).json).toEqual({ error: "intent_refused", detail: "expired" });
  });

  it("keeps a live intent, whose reads still count toward its budget after the sweep", async () => {
    const backend = await backendWith();
    const { sylo } = await personAndSylo(backend);
    expect((await register(sylo, sessionIntent(sylo).intent)).status).toBe(200);
    backend.clock.now += HOUR + INTENT_KEEP_MS + 1;
    const live = sessionIntent(sylo, { reads: 10 });
    expect((await register(sylo, live.intent)).status).toBe(200);
    openKeys(sylo, live.intent);
    const ctx = recordContext(m1.scope, m1.kind, m1.id, m1.version);
    const sealed = sylo.activation.seal({ chain: syloChain(sylo), scope: "core", ctx, plaintext: new TextEncoder().encode("x"), now: backend.clock.now });
    const write = service(sylo, request("POST", "/v1/changesets", changeset([{ op: "put", ...m1, envelope: ok(sealed).envelope }])), { intent: live.id });
    expect((await backend.send(write)).status).toBe(200);
    expect((await syloGet(sylo, live.id, TARGET)).json).toMatchObject({ used: 1 });

    expect(await sweepIntents(backend.pool, backend.clock.now)).toBe(1);
    expect(await registeredIds(backend)).toEqual([encodeBase64url(live.id)]);
    expect((await syloGet(sylo, live.id, TARGET)).json).toMatchObject({ used: 2 });
    expect((await register(sylo, live.intent)).json).toMatchObject({ reads: 10, used: 2 });
  });

  it("keeps a routine while a renewal of it is live, and forgets the two together once the routine ended", async () => {
    const backend = await backendWith();
    const { person, sylo } = await personAndSylo(backend);
    const start = backend.clock.now;
    const routine = signIntent(person, {
      kind: "routine",
      nbf: start,
      exp: start + 4 * DAY,
      reads: 10,
      routine: encodeBase64url(freshNonce()),
      schedule: { every: "day" },
      releases: 10,
    });
    const renewal = signIntent(person, { kind: "renewal", nbf: start, exp: start + 4 * DAY, parent: routine.id });
    const shorter = signIntent(person, { kind: "renewal", nbf: start, exp: start + DAY, parent: routine.id });
    expect((await register(sylo, routine.intent)).status).toBe(200);
    for (const renewed of [renewal, shorter]) {
      expect((await register(sylo, renewed.intent)).json).toMatchObject({ kind: "renewal", parent: encodeBase64url(routine.id), reads: 10 });
    }

    // The shorter renewal goes alone; the routine stays for the renewal still live, which registers as before.
    backend.clock.now = start + DAY + INTENT_KEEP_MS + 1;
    expect(await sweepIntents(backend.pool, backend.clock.now)).toBe(1);
    expect(await registeredIds(backend)).toEqual([routine.id, renewal.id].map((id) => encodeBase64url(id)));
    expect((await register(sylo, renewal.intent)).json).toMatchObject({ kind: "renewal", parent: encodeBase64url(routine.id), used: 0 });

    backend.clock.now = start + 4 * DAY + INTENT_KEEP_MS;
    expect(await sweepIntents(backend.pool, backend.clock.now)).toBe(0);
    backend.clock.now += 1;
    expect(await sweepIntents(backend.pool, backend.clock.now)).toBe(2);
    expect(await registeredIds(backend)).toEqual([]);
    // Registering either again is refused: the routine as expired, and the renewal as unknown, since rule 27 looks up its root first.
    expect((await register(sylo, routine.intent)).json).toEqual({ error: "intent_refused", detail: "expired" });
    expect((await register(sylo, renewal.intent)).json).toEqual({ error: "unknown_intent" });
  });

  it("drains a backlog bigger than a batch in one sweep", async () => {
    const backend = await backendWith();
    const { person } = await personAndSylo(backend);
    const now = backend.clock.now;
    const ids = (count: number) => Array.from({ length: count }, () => crypto.getRandomValues(new Uint8Array(32)));
    // Rows as registration keeps them, made in SQL: thousands of signed intents would take the core a while.
    const keep = (kept: readonly Uint8Array[], exp: number) =>
      backend.pool.query(
        "INSERT INTO api.intents (user_id, id, kind, root, intent, scopes, nbf, exp, reads, registered) " +
          "SELECT $1, id, 'session', id, $2, '[]', $3, $4, 1, $3 FROM unnest($5::bytea[]) AS id",
        [person.user.user, new Uint8Array([1]), exp - HOUR, exp, kept],
      );
    await keep(ids(2 * SWEEP_BATCH + 1), now);
    await keep(ids(1), now + HOUR);
    backend.clock.now += INTENT_KEEP_MS + 1;
    expect(await sweepIntents(backend.pool, backend.clock.now)).toBe(2 * SWEEP_BATCH + 1);
    const { rows } = await backend.pool.query("SELECT exp FROM api.intents");
    expect(rows).toEqual([{ exp: now + HOUR }]);
  });
});
