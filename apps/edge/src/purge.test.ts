// The edge's `edge_purge` in workerd (backend API spec, rule 122; key release spec, rule 52): a purge token the backend signed, for one
// account, for a minute, wipes that account's Sylo and its key-release object, and nothing else does. Behind the binding is the real
// key-release Worker, beside the edge in the tests' Worker (vitest.main.ts).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FAKE_API, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { THUMB_SCHEMA } from "./box/thumbs.ts";
import worker, { type EdgeEnv } from "./main.ts";
import { syloName } from "./session.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import { accountOf, type ClaimsOverride, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

const binding = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
// How long a Sylo may take to come back from its restart: room for a machine busy with other work.
const RESTART_MS = 5000;
// A test's own limit is above that wait: at the default 5 s the test is cut off by its own clock before its waits can give their answer.
const TEST_MS = RESTART_MS * 4;

let key: SessionKey;
let keys: string;

beforeAll(async () => {
  key = await sessionKey("session-1");
  keys = keysSecret(key);
});

beforeEach(async () => {
  await binding.fetch("https://keyrelease.internal/test/up");
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A fake Composio holding accounts of the person's Composio user and of someone else's, which the Worker's requests to Composio reach. */
function composioWith(user: string): { readonly composio: FakeComposio; readonly theirs: readonly string[]; readonly other: string } {
  const composio = new FakeComposio({ upstream: new FakeProviderServer(), toolkits: [{ slug: "example_mail", api: [FAKE_API], managed: true }] });
  const config = composio.authConfig("example_mail");
  const theirs = [
    composio.connect({ user, authConfig: config, subject: "ana", scopes: [] }),
    composio.connect({ user, authConfig: config, subject: "bo", scopes: [], status: "INITIATED" }),
  ];
  const other = composio.connect({ user: "someone-else-entirely", authConfig: config, subject: "cy", scopes: [] });
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://backend.composio.dev/")) {
      return real(input, init);
    }
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const answer = await composio.fetch(url, { method: init?.method ?? "GET", headers });
    return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
  });
  return { composio, theirs, other };
}

function edgeEnv(): EdgeEnv {
  return { ...env, SESSION_TOKEN_KEYS: keys };
}

/** A purge token as the backend issues one: for a minute, naming the account, unless the claims say otherwise. */
function purgeToken(account: string, claims: ClaimsOverride = {}): Promise<string> {
  const now = Date.now();
  return mintToken(key, { acct: account, aud: "purge", dev: undefined, iat: now, exp: now + 60_000, ...claims });
}

function purge(account: string, init: { readonly token?: string; readonly method?: string; readonly body?: string } = {}): Promise<Response> {
  const headers = init.token === undefined ? undefined : { authorization: `Bearer ${init.token}` };
  const request = new Request(`https://edge.example.com/v1/purge/${account}`, {
    method: init.method ?? "POST",
    ...(headers === undefined ? {} : { headers }),
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  return worker.fetch(request, edgeEnv());
}

function sylo(account: string) {
  return syloStub(env, syloName(account, "main"));
}

function person(account: string) {
  return persons.get(persons.idFromName(`${account}.main`));
}

/** Something of the account's in both objects: a marker and an alarm in its Sylo, a cancel record and a stamp in its key-release object. */
async function plant(account: string): Promise<number> {
  await runInDurableObject(sylo(account), async (_instance, state) => {
    state.storage.kv.put("planted", true);
    await state.storage.setAlarm(Date.now() + 3_600_000);
  });
  return runInDurableObject(person(account), (_instance, state) => {
    state.storage.sql.exec("INSERT INTO cancels (names, target) VALUES ('routine', 'AAAAAAAAAAAAAAAAAAAAAA')");
    state.storage.sql.exec("INSERT INTO stamps (device, seen) VALUES (?, ?)", new Uint8Array(16).fill(1), Date.now());
    return Number(state.storage.kv.get("since"));
  });
}

/** What each object still holds of the account: the Sylo's marker and alarm, the key-release object's rows and storage start. */
async function heldBy(account: string) {
  const held = await vi.waitFor(
    () =>
      runInDurableObject(sylo(account), async (_instance, state) => ({
        planted: state.storage.kv.get("planted") ?? null,
        alarm: await state.storage.getAlarm(),
      })),
    { timeout: RESTART_MS },
  );
  const kept = await runInDurableObject(person(account), (_instance, state) => ({
    rows: [...state.storage.sql.exec("SELECT (SELECT count(*) FROM cancels) + (SELECT count(*) FROM stamps) AS n")][0]?.n,
    since: Number(state.storage.kv.get("since")),
  }));
  return { ...held, ...kept };
}

describe("edge_purge", { timeout: TEST_MS }, () => {
  it("wipes the sealed page stills of the account's tasks with the rest of its storage (client protocol, rule 871)", async () => {
    const account = accountOf(67);
    await plant(account);
    await runInDurableObject(sylo(account), (_instance, state) => {
      state.storage.sql.exec(THUMB_SCHEMA);
      for (const table of ["box_thumbs", "box_stills"]) {
        state.storage.sql.exec(
          `INSERT INTO ${table} (run, thread, at, w, h, kept_until, sealed) VALUES ('run-x', NULL, 1, 768, 1536, ${Date.now() + 86_400_000}, x'0102')`,
        );
      }
    });
    const rows = () =>
      vi.waitFor(
        () =>
          runInDurableObject(sylo(account), (_instance, state) => {
            const count = (table: string) => {
              try {
                return Number(state.storage.sql.exec(`SELECT count(*) AS n FROM ${table}`).one().n);
              } catch {
                return 0;
              }
            };
            return count("box_thumbs") + count("box_stills");
          }),
        { timeout: RESTART_MS },
      );
    expect(await rows()).toBe(2);
    expect((await purge(account, { token: await purgeToken(account) })).status).toBe(200);
    expect(await rows()).toBe(0);
  });

  it("wipes the ids of deleted messages kept with their tombstones (client protocol, rule 18) with the rest of its storage", async () => {
    const account = accountOf(68);
    await plant(account);
    // A tombstone as the Sylo's own store writes one for the person's message 1 (`deleteMessage`), in the table its start made.
    await runInDurableObject(sylo(account), (_instance, state) => {
      state.storage.sql.exec("INSERT INTO erasures (seq, at, thread, record, client_message_id) VALUES (2, 2000, '~1', 'e2', 'deleted-send')");
    });
    const ids = () =>
      vi.waitFor(
        () =>
          runInDurableObject(sylo(account), (_instance, state) => {
            try {
              return Number(state.storage.sql.exec("SELECT count(*) AS n FROM erasures WHERE client_message_id IS NOT NULL").one().n);
            } catch {
              return 0;
            }
          }),
        { timeout: RESTART_MS },
      );
    expect(await ids()).toBe(1);
    expect((await purge(account, { token: await purgeToken(account) })).status).toBe(200);
    expect(await ids()).toBe(0);
  });

  it("wipes the account's Sylo and key-release object for the backend's purge token, and a retry wipes nothing more", async () => {
    const account = accountOf(61);
    const since = await plant(account);
    expect(await heldBy(account)).toMatchObject({ planted: true, rows: 2 });

    const wiped = await purge(account, { token: await purgeToken(account) });
    expect([wiped.status, await wiped.json()]).toEqual([200, {}]);
    const after = await heldBy(account);
    expect(after).toMatchObject({ planted: null, alarm: null, rows: 0 });
    expect(after.since).toBeGreaterThanOrEqual(since);

    const again = await purge(account, { token: await purgeToken(account) });
    expect([again.status, await again.json()]).toEqual([200, {}]);
  });

  it("refuses every token but a purge token for this account, for a minute, in this environment, wiping nothing", async () => {
    const account = accountOf(62);
    await plant(account);
    // One clock for the token issued for a millisecond too long: its `iat` and `exp` read apart could be a tick nearer a minute.
    const now = Date.now();
    const refused = [
      undefined,
      await mintToken(key, { acct: account }),
      await purgeToken(accountOf(63)),
      await purgeToken(account, { iat: now, exp: now + 60_001 }),
      await purgeToken(account, { env: "staging" }),
      await purgeToken(account, { iat: Date.now() - 120_000, exp: Date.now() - 60_000 }),
      await mintToken(await sessionKey("session-1"), { acct: account, aud: "purge", dev: undefined, exp: Date.now() + 60_000 }),
    ];
    for (const token of refused) {
      const answer = await purge(account, token === undefined ? {} : { token });
      expect([answer.status, await answer.json()]).toEqual([401, { error: "unauthenticated" }]);
    }
    const token = await purgeToken(account);
    expect((await purge(account, { token, method: "GET" })).status).toBe(404);
    expect((await purge(account, { token, body: "{}" })).status).toBe(400);
    expect((await purge(`${account}?now=1`, { token })).status).toBe(400);
    expect(await heldBy(account)).toMatchObject({ planted: true, rows: 2 });
  });

  it("restarts the account's Sylo through the route's second call, once the wipe has answered, so the call that wiped it never fails", async () => {
    const account = accountOf(65);
    await plant(account);
    // Something only this instance holds, as its keys and its runs are: a fresh one after the restart has none of it.
    await runInDurableObject(sylo(account), (instance) => {
      Reflect.set(instance, "heldInMemory", true);
    });
    expect((await purge(account, { token: await purgeToken(account) })).status).toBe(200);
    await vi.waitFor(async () => expect(await runInDurableObject(sylo(account), (instance) => Reflect.get(instance, "heldInMemory") ?? null)).toBeNull(), {
      timeout: RESTART_MS,
    });
    expect(await heldBy(account)).toMatchObject({ planted: null, alarm: null });
  });

  /** Records the aborts of the account's Sylo instead of making them, and lets `sync` take `syncMs` (a deployed commit's round trip) first. */
  async function watching(account: string, syncMs: number, failSync = false): Promise<string[]> {
    const order: string[] = [];
    await runInDurableObject(sylo(account), (instance) => {
      const ctx = Reflect.get(instance, "ctx") as DurableObjectState;
      const sync = ctx.storage.sync.bind(ctx.storage);
      Object.defineProperty(ctx.storage, "sync", {
        configurable: true,
        value: async () => {
          order.push("sync");
          await new Promise((resolve) => setTimeout(resolve, syncMs));
          if (failSync) {
            throw new Error("sync failed");
          }
          await sync();
          order.push("synced");
        },
      });
      Object.defineProperty(ctx, "abort", {
        configurable: true,
        value: () => {
          order.push("abort");
        },
      });
    });
    return order;
  }

  it("answers the purge with the wipe on disk and nothing aborted, and restarts only when asked to, or else after the fallback", async () => {
    const account = accountOf(70);
    await plant(account);
    // On a deployed Durable Object the answer waits for the wipe's writes (the output gate), and an abort that comes first fails the call after
    // everything was deleted: the edge answers `unavailable`, and the backend repeats the whole purge each minute. The sync is slow here, as a
    // commit's round trip is, so a purge that does not wait for it, or aborts on a timer of its own, comes back different.
    const order = await watching(account, 50);
    await expect(sylo(account).purgeAccount()).resolves.toBeUndefined();
    expect(order).toEqual(["sync", "synced"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(order).toEqual(["sync", "synced"]);
    await sylo(account).restartAfterPurge();
    expect(order).toEqual(["sync", "synced", "abort"]);
  });

  it("restarts a purged Sylo whose sync failed after the wipe, so it does not stay live holding the account", async () => {
    const account = accountOf(71);
    await plant(account);
    const order = await watching(account, 0, true);
    // In the object itself: over RPC, a rejected call is also reported as an unhandled rejection of its own.
    const outcome = await runInDurableObject(sylo(account), (instance: Sylo) =>
      instance.purgeAccount().then(
        () => "purged",
        (error: unknown) => (error instanceof Error ? error.message : "failed"),
      ),
    );
    expect(outcome).toBe("sync failed");
    await vi.waitFor(() => expect(order).toEqual(["sync", "abort"]), { timeout: RESTART_MS });
  });

  it("leaves a Sylo that was never purged alone when asked to restart after a purge", async () => {
    const account = accountOf(72);
    await plant(account);
    const order = await watching(account, 0);
    await runInDurableObject(sylo(account), (instance) => {
      Reflect.set(instance, "heldInMemory", true);
    });
    await sylo(account).restartAfterPurge();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(order).toEqual([]);
    expect(await runInDurableObject(sylo(account), (instance) => Reflect.get(instance, "heldInMemory") ?? null)).toBe(true);
  });

  it("answers unavailable while the key-release Worker is out of reach, and wipes it once the backend asks again", async () => {
    const account = accountOf(64);
    await plant(account);
    await binding.fetch("https://keyrelease.internal/test/down");
    const down = await purge(account, { token: await purgeToken(account) });
    expect([down.status, await down.json()]).toEqual([503, { error: "unavailable" }]);
    expect(await heldBy(account)).toMatchObject({ planted: null, rows: 2 });
    await binding.fetch("https://keyrelease.internal/test/up");
    expect((await purge(account, { token: await purgeToken(account) })).status).toBe(200);
    expect(await heldBy(account)).toMatchObject({ rows: 0 });
  });

  it("deletes every account of the person's at Composio before wiping, and wipes nothing while Composio is out of reach", async () => {
    const account = accountOf(66);
    await plant(account);
    const user = "composio-user-0000000001";
    await runInDurableObject(sylo(account), (_instance, state) => {
      state.storage.kv.put("composioUser", user);
    });
    const { composio, theirs, other } = composioWith(user);
    composio.fail("list", { kind: "status", status: 503 });
    const down = await purge(account, { token: await purgeToken(account) });
    expect([down.status, await down.json()]).toEqual([503, { error: "unavailable" }]);
    expect(await heldBy(account)).toMatchObject({ planted: true });
    expect(composio.deleted).toEqual([]);
    const up = await purge(account, { token: await purgeToken(account) });
    expect([up.status, await up.json()]).toEqual([200, {}]);
    expect(composio.deleted).toEqual(theirs.map((id) => ({ id, revoke: true })));
    expect([...composio.accounts.keys()]).toEqual([other]);
    expect(await heldBy(account)).toMatchObject({ planted: null, rows: 0 });
  });
});
