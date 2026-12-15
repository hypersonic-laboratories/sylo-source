// A home's Sylo and what it takes for a backend: its records and blobs in its own storage, the account's routes through the keeper with no key
// of ours, intents registered as the backend registers them (a renewal with its root), the `home` deployment's answers, and no jurisdiction for
// its namespace.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { recordedWords } from "@sylo/loop/person-record";
import { serviceHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MEMORY_KINDS } from "@sylo/protocol/client/drive";
import { describe, expect, it } from "vitest";
import {
  acceptsDevTokens,
  acceptsPlainStore,
  cryptoEnvironment,
  isHome,
  linksBrowsersOnFirstUse,
  needsBackend,
  needsSessionKeys,
  offersDevRoutes,
  offersHands,
  readDeployment,
} from "../env.ts";
import { History } from "../history.ts";
import { sendOutbox } from "../outbox.ts";
import { RoutineDesk } from "../routines.ts";
import { SealedStore } from "../sealed-store.ts";
import { buffer } from "../sql-values.ts";
import { type Sylo, syloNamespace, syloStub } from "../sylo.ts";
import type { SyloEnv } from "../sylo-env.ts";
import { type LiveIntent, SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import { FakeDisk } from "../test-disk.ts";
import { HomeBackend } from "./backend.ts";
import { KEEPER_BACKEND_PATH } from "./keeper.ts";

const person = new TestPerson();
const HOUR = 3_600_000;

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

function anyStorage(): DurableObjectStub<Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

async function unlocked(storage: DurableObjectStorage): Promise<{ readonly keys: SyloKeys; readonly session: LiveIntent }> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  const session = keys.session();
  if (!opened.ok || session === undefined) {
    throw new Error("no session");
  }
  return { keys, session };
}

/** A keeper that keeps every request it is sent and answers the backend's way for a route it can't serve. */
class FakeKeeper {
  readonly sent: Request[] = [];

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    this.sent.push(new Request(input, init));
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
}

/** A home's backend over `storage` with the person's session open, and its keeper. */
async function atHome(storage: DurableObjectStorage): Promise<{ readonly backend: HomeBackend; readonly keeper: FakeKeeper; readonly session: LiveIntent }> {
  const { keys, session } = await unlocked(storage);
  const keeper = new FakeKeeper();
  const backend = HomeBackend.open(storage, { HOME_KEEPER: keeper as unknown as Fetcher }, cryptoModule, "local", encodeBase64url(person.account), keys);
  return { backend, keeper, session };
}

describe("the home deployment", () => {
  it("answers every predicate as an unknown deployment does, but the environment its keys are of: what it offers follows its account's", () => {
    const home = readDeployment("home");
    expect(home).toBe("home");
    expect(isHome(home)).toBe(true);
    expect(isHome(readDeployment("local"))).toBe(false);
    for (const predicate of [acceptsDevTokens, acceptsPlainStore, offersDevRoutes, offersHands, linksBrowsersOnFirstUse, needsBackend, needsSessionKeys]) {
      expect(predicate(home), predicate.name).toBe(false);
    }
    expect(cryptoEnvironment(home, { HOME_ENVIRONMENT: "staging" })).toBe("staging");
    expect(cryptoEnvironment(home, { HOME_ENVIRONMENT: "production" })).toBe("production");
    expect(cryptoEnvironment(home, { HOME_ENVIRONMENT: "home" })).toBeUndefined();
    expect(cryptoEnvironment(home, {})).toBeUndefined();
    expect(cryptoEnvironment("staging", { HOME_ENVIRONMENT: "production" })).toBe("staging");
  });

  it("makes its Sylos with no jurisdiction, as workerd has none", () => {
    const at = (deployment: string): DurableObjectNamespace<Sylo> => syloNamespace({ ...env, SYLO_ENV: deployment } as SyloEnv, "someone.main");
    expect(at("home")).toBe(env.SYLO);
    expect(at("local")).toBe(env.SYLO);
  });
});

describe("HomeBackend", () => {
  it("keeps the outbox's records in the object's own storage and sends the account's routes to the keeper, unsigned by any key of ours", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const keeper = new FakeKeeper();
      const backend = HomeBackend.open(
        state.storage,
        { HOME_KEEPER: keeper as unknown as Fetcher },
        cryptoModule,
        "local",
        encodeBase64url(person.account),
        keys,
      );
      const store = new SealedStore(state.storage, keys);
      await store.notes.add("Kept at home", 1000, { outside: false });
      expect(await sendOutbox(store.outbox, (body) => backend.changeset(session, body))).toBe("drained");
      const listed = await backend.listRecords(session, "core", "note", undefined);
      expect(listed.ok && listed.body.records).toHaveLength(1);
      expect(keeper.sent).toHaveLength(0);

      // An intent is registered here, checked as the backend checks one, since nothing is read at the backend under it (home spec, rule 34).
      expect(await backend.register(session)).toMatchObject({ ok: true, body: { kind: "session", used: 0 } });
      expect(keeper.sent).toHaveLength(0);
      expect(await backend.notify("message")).toMatchObject({ ok: false, status: 503, code: "unavailable" });
      const [sent] = keeper.sent;
      expect(sent?.method).toBe("POST");
      expect(new URL(sent?.url ?? "").pathname).toBe(`${KEEPER_BACKEND_PATH}/v1/notify`);
      expect(sent?.headers.get(serviceHeaders.account)).toBe(encodeBase64url(person.account));
      // The keeper signs a host request with the computer's device key: nothing here names or signs with a service key.
      expect(sent?.headers.get(serviceHeaders.key)).toBeNull();
      expect(sent?.headers.get(serviceHeaders.signature)).toBeNull();
    });
  });

  it("reads the account's plan through the keeper with no intent, unsigned by any key of ours", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const sent: Request[] = [];
      const keeper = {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          sent.push(new Request(input, init));
          return Response.json({ plan: "plus" });
        },
      };
      const backend = HomeBackend.open(
        state.storage,
        { HOME_KEEPER: keeper as unknown as Fetcher },
        cryptoModule,
        "local",
        encodeBase64url(person.account),
        keys,
      );
      expect(await backend.plan()).toEqual({ ok: true, body: { plan: "plus" } });
      expect(sent).toHaveLength(1);
      expect(new URL(sent[0]?.url ?? "").pathname).toBe(`${KEEPER_BACKEND_PATH}/v1/plan`);
      expect(sent[0]?.headers.get(serviceHeaders.intent)).toBeNull();
      expect(sent[0]?.headers.get(serviceHeaders.key)).toBeNull();
      expect(sent[0]?.headers.get(serviceHeaders.signature)).toBeNull();
    });
  });

  it("reads what the account holds through the keeper with no intent, which the keeper would refuse (the home spec, rule 38)", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const sent: Request[] = [];
      const keeper = {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          sent.push(request);
          // As the keeper's host routes do: a request that names an intent is not one it will sign.
          return request.headers.get(serviceHeaders.intent) === null
            ? Response.json({ used: 5, limit: 100, reserve: 10 })
            : Response.json({ error: "not_allowed" }, { status: 403 });
        },
      };
      const backend = HomeBackend.open(
        state.storage,
        { HOME_KEEPER: keeper as unknown as Fetcher },
        cryptoModule,
        "local",
        encodeBase64url(person.account),
        keys,
      );
      expect(await backend.usage(session)).toEqual({ ok: true, body: { used: 0, limit: 100, reserve: 10, memory: 0, files: 0 } });
      expect(new URL(sent[0]?.url ?? "").pathname).toBe(`${KEEPER_BACKEND_PATH}/v1/usage`);
    });
  });

  it("counts what its own store holds as the backend counts a cloud Sylo's, split the same way, and takes only the plan's limit from the backend", async () => {
    const own = new TestPerson(["connectors", "conversation", "core", "files"]);
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", own.account, state.storage);
      const frame = own.session(keys.activationKey);
      const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => own.heads);
      if (!opened.ok) {
        throw new Error("no session");
      }
      // The backend's own count is the account's backups and vault: a copy of this store, which the answer leaves out.
      const keeper = { fetch: async () => Response.json({ used: 9_000_000, limit: 100_000_000_000, reserve: 10, memory: 0, files: 0 }) };
      const backend = HomeBackend.open(
        state.storage,
        { HOME_KEEPER: keeper as unknown as Fetcher, HOME_BLOBS: new FakeDisk() as unknown as Fetcher },
        cryptoModule,
        "local",
        encodeBase64url(own.account),
        keys,
      );
      const store = new SealedStore(state.storage, keys);
      await store.notes.add("The spare key is under the mat", 1000, { outside: false });
      await store.transcript.admit({ from: "person", text: "Kept at home", clientMessageId: "c-1" }, 2000);
      expect(await sendOutbox(store.outbox, (body) => backend.changeset(opened.intent, body))).toBe("drained");
      const clip = own.seal("files", { use: "blob", scope: "files", id: "clip-1" }, "a clip's sealed bytes ".repeat(400));
      const chat = own.seal("conversation", { use: "blob", scope: "conversation", id: "att-1" }, "an attachment's sealed bytes");
      expect(await backend.putBlob(opened.intent, "clip-1", clip)).toMatchObject({ ok: true });
      expect(await backend.putBlob(opened.intent, "att-1", chat)).toMatchObject({ ok: true });
      expect(await backend.deleteBlob(opened.intent, "att-1", "idem-1")).toMatchObject({ ok: true });

      const rows = state.storage.sql.exec("SELECT scope, kind, length(envelope) AS bytes FROM home_records").toArray();
      const sum = (pick: (row: Record<string, SqlStorageValue>) => boolean): number => rows.filter(pick).reduce((total, row) => total + Number(row.bytes), 0);
      const memory = sum((row) => row.scope === "core" && (MEMORY_KINDS as readonly unknown[]).includes(row.kind));
      expect(memory).toBeGreaterThan(0);
      const answer = await backend.usage(opened.intent);
      expect(answer).toEqual({
        ok: true,
        body: { used: sum(() => true) + clip.length + Math.min(256, chat.length), limit: 100_000_000_000, reserve: 10, memory, files: clip.length },
      });
    });
  });

  it("answers a backend it can't reach as it was answered, counting nothing", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const backend = HomeBackend.open(
        state.storage,
        { HOME_KEEPER: new FakeKeeper() as unknown as Fetcher },
        cryptoModule,
        "local",
        encodeBase64url(person.account),
        keys,
      );
      expect(await backend.usage(session)).toMatchObject({ ok: false, status: 503, code: "unavailable" });
    });
  });

  it("answers the account's routes as unreachable while no keeper is bound", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const backend = HomeBackend.open(state.storage, {}, cryptoModule, "local", encodeBase64url(person.account), keys);
      expect(await backend.notify("message")).toEqual({ ok: false, status: 0, code: "unreachable" });
      await expect(backend.heads(0)).rejects.toThrow(/unreachable/);
    });
  });

  it("registers a routine's root, then its renewal with the root's read budget and the root as its parent, and answers the same again", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend, keeper } = await atHome(state.storage);
      const root = person.routineIntent({ schedule: { tz: "UTC", at: [540] }, scopes: ["core"] });
      const renewal = person.renewal(root, [person.current("core")]);
      const signed = person.crypto.decodeObject("intent", root.bytes);
      const reads = signed.ok ? signed.object.reads : undefined;
      const registered = await backend.register(root);
      expect(registered).toMatchObject({ ok: true, body: { id: encodeBase64url(root.id), kind: "routine", reads, used: 0 } });
      expect(registered.ok && "parent" in registered.body).toBe(false);
      const renewed = await backend.register(renewal);
      expect(renewed).toEqual({
        ok: true,
        body: {
          id: encodeBase64url(renewal.id),
          kind: "renewal",
          scopes: [person.current("core")],
          nbf: expect.any(Number) as number,
          exp: registered.ok ? registered.body.exp : 0,
          reads,
          used: 0,
          parent: encodeBase64url(root.id),
        },
      });
      expect(await backend.register(root)).toEqual(registered);
      expect(await backend.register(renewal)).toEqual(renewed);
      expect(keeper.sent).toHaveLength(0);
    });
  });

  it("refuses a renewal whose root it never registered as the backend does, `unknown_intent`, and takes it once the root is", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend, session } = await atHome(state.storage);
      const root = person.routineIntent({ schedule: { tz: "UTC", at: [540] }, scopes: ["core"] });
      const renewal = person.renewal(root, [person.current("core")]);
      expect(await backend.register(renewal)).toEqual({ ok: false, status: 403, code: "unknown_intent" });
      expect(await backend.register(session)).toMatchObject({ ok: true, body: { kind: "session" } });
      expect(await backend.register(renewal)).toEqual({ ok: false, status: 403, code: "unknown_intent" });
      expect(await backend.register(root)).toMatchObject({ ok: true });
      expect(await backend.register(renewal)).toMatchObject({ ok: true, body: { parent: encodeBase64url(root.id) } });
    });
  });

  it("checks a renewal with the root it names: refused `wrong_parent` where that root doesn't stand for it, taken where it does", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend } = await atHome(state.storage);
      const brief = person.routineIntent({ schedule: { tz: "UTC", at: [540] }, scopes: ["core"] });
      const digest = person.routineIntent({ schedule: { tz: "UTC", at: [600] }, scopes: ["connectors", "core"] });
      expect(await backend.register(brief)).toMatchObject({ ok: true });
      expect(await backend.register(digest)).toMatchObject({ ok: true });
      const digestScopes = [person.current("connectors"), person.current("core")];
      // Named as the brief's renewal, with the digest's scopes: one the brief doesn't name.
      expect(await backend.register(person.renewal(brief, digestScopes))).toEqual({ ok: false, status: 403, code: "intent_refused", detail: "wrong_parent" });
      expect(await backend.register(person.renewal(digest, digestScopes))).toMatchObject({ ok: true, body: { parent: encodeBase64url(digest.id) } });
      expect(await backend.register(person.renewal(brief, [person.current("core")]))).toMatchObject({ ok: true, body: { parent: encodeBase64url(brief.id) } });
    });
  });

  it("refuses a renewal of a root a device cancelled, as the core does with the root it names", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend } = await atHome(state.storage);
      const root = person.routineIntent({ schedule: { tz: "UTC", at: [540] }, scopes: ["core"] });
      expect(await backend.register(root)).toMatchObject({ ok: true });
      state.storage.sql.exec("INSERT INTO cancel_records (names, target) VALUES ('routine', ?)", root.routine);
      expect(await backend.register(person.renewal(root, [person.current("core")]))).toEqual({
        ok: false,
        status: 403,
        code: "intent_refused",
        detail: "cancelled",
      });
    });
  });

  it("refuses a hands intent and bytes that aren't an intent before checking them, as the backend does", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend } = await atHome(state.storage);
      const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
      const browser = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
      const now = Date.now();
      const members = { kind: "hands", account: person.account, bundle: person.chain.last().head, scopes: [], nbf: now - 1000, exp: now + HOUR, browser };
      const signed = person.device.sign("intent", members, "passcode");
      if (!signed.ok) {
        throw new Error(signed.code);
      }
      expect(await backend.register({ bytes: signed.signed })).toEqual({ ok: false, status: 403, code: "intent_refused", detail: "wrong_audience" });
      expect(await backend.register({ bytes: new Uint8Array([1, 2, 3]) })).toMatchObject({ ok: false, status: 403, code: "intent_refused" });
    });
  });

  it("reads a Sylo's history back from the home's own records, as a storage carried to another object would", async () => {
    let rows: Record<string, SqlStorageValue>[] = [];
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const backend = HomeBackend.open(state.storage, {}, cryptoModule, "local", encodeBase64url(person.account), keys);
      const store = new SealedStore(state.storage, keys);
      await store.transcript.admit({ from: "person", text: "Kept at home", clientMessageId: "c-1" }, 1000);
      await store.notes.add("The spare key is under the mat", 2000, { outside: false });
      expect(await sendOutbox(store.outbox, (body) => backend.changeset(session, body))).toBe("drained");
      rows = state.storage.sql.exec("SELECT * FROM home_records").toArray();
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { keys, session } = await unlocked(state.storage);
      const backend = HomeBackend.open(state.storage, {}, cryptoModule, "local", encodeBase64url(person.account), keys);
      for (const row of rows) {
        state.storage.sql.exec("INSERT INTO home_records (scope, kind, id, version, at, envelope) VALUES (?, ?, ?, ?, ?, ?)", ...Object.values(row));
      }
      const store = new SealedStore(state.storage, keys);
      expect(await new History(store, keys, backend).restore(session)).toMatchObject({ ok: true, messages: 1, notes: 1 });
      expect((await store.transcript.latest(0, 10)).map((message) => recordedWords(message))).toEqual(["Kept at home"]);
    });
  });
});

/** The routines desk of a Sylo at home, registering through `backend` as the Sylo wires it, with the rest of the Sylo stood in for: no turns, runs or devices. */
function homeRoutines(storage: DurableObjectStorage, backend: HomeBackend): RoutineDesk {
  return new RoutineDesk({
    storage,
    log: () => undefined,
    keys: {
      decodeObject: () => ({ ok: false, code: "malformed" }),
      verifyBackground: async () => ({ ok: false, code: "malformed" }),
      encodeAllowances: () => ({ ok: false, code: "invalid_object" }),
      listedEpochs: () => [],
      unlocked: true,
      seal: () => new Uint8Array(),
      sealToWait: () => new Uint8Array(),
      sealWaiting: () => ({ ok: false, code: "malformed" }),
      open: () => new TextEncoder().encode(JSON.stringify({ title: "Brief", instructions: "Weather" })),
    },
    heads: async () => [],
    now: () => Date.now(),
    ready: () => true,
    broadcast: () => undefined,
    sendTo: () => undefined,
    changed: () => undefined,
    register: async (intent) => {
      const answer = await backend.register({ bytes: intent });
      return answer.ok ? { ok: true } : { ok: false, code: answer.code, ...(answer.detail === undefined ? {} : { detail: answer.detail }) };
    },
    say: async () => undefined,
    toRun: async () => false,
    toTurns: () => undefined,
    serialize: (task) => task(),
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
  });
}

describe("a routine at home", () => {
  it("is registered once a device renews it, its root first, and stays registered", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { backend } = await atHome(state.storage);
      const desk = homeRoutines(state.storage, backend);
      const root = person.routineIntent({ schedule: { tz: "UTC", at: [540] }, scopes: ["core"] });
      const renewal = person.renewal(root, [person.current("core")]);
      // As the desk keeps a routine once a device's renewal of it is taken: the renewal its newest intent, not yet registered.
      state.storage.sql.exec(
        `INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, record, sealed, created_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, 0, ?, '[{"scope":"core","epoch":1}]', 'active', 'routine-x', x'00', 0)`,
        root.routine,
        buffer(root.bytes),
        encodeBase64url(root.id),
        Date.now() + 400 * 24 * HOUR,
        buffer(renewal.bytes),
        encodeBase64url(renewal.id),
        JSON.stringify({ tz: "UTC", at: [540] }),
      );
      expect(await desk.registered(root.routine)).toBe(true);
      expect(state.storage.sql.exec("SELECT registered, register_refused FROM routines").toArray()).toEqual([{ registered: 1, register_refused: null }]);
    });
  });
});
